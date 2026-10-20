"""Profile resolution tests exercise Instaloader with isolated API responses."""
import contextlib
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
import instagram_profile
import instaloader
import requests


class ProfileResolutionTests(unittest.TestCase):
    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        loader = self.stack.enter_context(instaloader.Instaloader(quiet=True))
        self.context = loader.context
        self.context.username = "viewer"
        self.search = self.stack.enter_context(patch.object(self.context, "get_json", return_value={
            "users": [{"user": {"pk": "55", "username": "alice"}}]}))
        self.profile_query = self.stack.enter_context(patch.object(self.context, "doc_id_graphql_query",
            return_value={"data": {"user": {"pk": "55", "username": "alice", "full_name": "Fresh Alice"}}}))
        self.stack.enter_context(patch.object(instaloader.Profile, "from_username",
            side_effect=AssertionError("Obsolete username lookup attempted")))
        self.stack.enter_context(patch.object(requests.Session, "send",
            side_effect=AssertionError("Unexpected network request")))

    def test_new_profile_uses_only_exact_case_insensitive_match_and_fresh_information(self):
        self.search.return_value = {"users": [
            {"user": {"pk": "66", "username": "alice_other"}},
            {"user": {"pk": "77", "username": "malice"}},
            {"user": {"pk": "55", "username": "ALICE", "full_name": "Stale Alice"}},
        ]}
        profile = instagram_profile.resolve_profile(self.context, "Alice")
        self.assertEqual(profile.userid, 55)
        self.assertEqual(profile.username, "alice")
        self.assertEqual(profile.full_name, "Fresh Alice")
        self.search.assert_called_once_with("web/search/topsearch/", params={
            "context": "blended", "query": "alice", "include_reel": False, "__a": 1})
        self.assertEqual(self.profile_query.call_count, 1)
        self.assertEqual(self.profile_query.call_args.args[1]["id"], "55")

    def test_saved_account_id_bypasses_search_and_verifies_fresh_information(self):
        profile = instagram_profile.resolve_profile(self.context, "alice", "55")
        self.assertEqual(profile.userid, 55)
        self.assertEqual(profile.full_name, "Fresh Alice")
        self.search.assert_not_called()
        self.profile_query.assert_called_once()

    def test_no_exact_match_does_not_claim_the_account_is_nonexistent(self):
        for users in [[], [{"user": {"pk": "66", "username": "alice_other"}}]]:
            with self.subTest(users=users):
                self.search.return_value = {"users": users}
                with self.assertRaisesRegex(instaloader.BadResponseException, "no exact match"):
                    instagram_profile.resolve_profile(self.context, "alice")
        self.profile_query.assert_not_called()

    def test_duplicate_exact_results_with_the_same_id_are_unambiguous(self):
        self.search.return_value = {"users": [
            {"user": {"pk": "55", "username": "alice"}},
            {"user": {"pk": 55, "username": "ALICE"}},
        ]}
        self.assertEqual(instagram_profile.resolve_profile(self.context, "alice").userid, 55)

    def test_conflicting_ids_for_the_same_username_are_rejected_before_profile_access(self):
        self.search.return_value = {"users": [
            {"user": {"pk": "55", "username": "alice"}},
            {"user": {"pk": "66", "username": "ALICE"}},
        ]}
        with self.assertRaisesRegex(instaloader.BadResponseException, "conflicting account IDs"):
            instagram_profile.resolve_profile(self.context, "alice")
        self.profile_query.assert_not_called()

    def test_malformed_search_results_are_reported_as_lookup_errors(self):
        for response in [None, {"users": None}, {"users": "invalid"}, {"users": [{}]},
                         {"users": [{"user": None}]}, {"users": [{"user": {"username": "alice"}}]},
                         {"users": [{"user": {"pk": "55", "username": None}}]}]:
            with self.subTest(response=response):
                self.search.return_value = response
                with self.assertRaisesRegex(instaloader.BadResponseException, "malformed profile data"):
                    instagram_profile.resolve_profile(self.context, "alice")
        self.profile_query.assert_not_called()

    def test_search_ids_must_be_positive_integer_ids_without_coercion(self):
        for account_id in [None, "", "bad-id", "0", "-1", "055", True, 55.5]:
            with self.subTest(account_id=account_id):
                self.search.return_value = {"users": [{"user": {"pk": account_id, "username": "alice"}}]}
                with self.assertRaisesRegex(instaloader.BadResponseException, "malformed profile data"):
                    instagram_profile.resolve_profile(self.context, "alice")
        self.profile_query.assert_not_called()

    def test_invalid_saved_ids_are_rejected_without_requests(self):
        for account_id in ["", "bad-id", 0, -1, True, 55.5]:
            with self.subTest(account_id=account_id):
                with self.assertRaisesRegex(ValueError, "positive integer"):
                    instagram_profile.resolve_profile(self.context, "alice", account_id)
        self.search.assert_not_called()
        self.profile_query.assert_not_called()

    def test_fresh_profile_must_match_both_resolved_id_and_requested_username(self):
        for known_id in [None, "55"]:
            for user in [{"pk": "55", "username": "bob", "full_name": "Bob"},
                         {"pk": "66", "username": "alice", "full_name": "Alice"}]:
                with self.subTest(known_id=known_id, user=user):
                    self.profile_query.return_value = {"data": {"user": user}}
                    with self.assertRaisesRegex(ValueError, "no longer matches"):
                        instagram_profile.resolve_profile(self.context, "alice", known_id)

    def test_malformed_fresh_profile_is_rejected(self):
        self.profile_query.return_value = {"data": {"user": {
            "pk": True, "username": "alice", "full_name": "Alice"}}}
        with self.assertRaisesRegex(instaloader.BadResponseException, "malformed profile information"):
            instagram_profile.resolve_profile(self.context, "alice")

    def test_missing_browser_session_stops_before_lookup(self):
        self.context.username = None
        with self.assertRaisesRegex(instaloader.LoginRequiredException, "browser session"):
            instagram_profile.resolve_profile(self.context, "alice")
        self.search.assert_not_called()
        self.profile_query.assert_not_called()

    def test_search_authentication_and_rate_limit_errors_propagate_without_other_requests(self):
        for error in [instaloader.LoginRequiredException("Login required"),
                      instaloader.AbortDownloadException("401 Unauthorized"),
                      instaloader.AbortDownloadException("429 Too Many Requests")]:
            with self.subTest(error=error):
                self.search.reset_mock()
                self.search.side_effect = error
                with self.assertRaises(type(error)) as caught:
                    instagram_profile.resolve_profile(self.context, "alice")
                self.assertIs(caught.exception, error)
                self.search.assert_called_once()
        self.profile_query.assert_not_called()

    def test_verification_rate_limit_propagates_without_another_search(self):
        error = instaloader.AbortDownloadException("429 Too Many Requests")
        self.profile_query.side_effect = error
        with self.assertRaises(instaloader.AbortDownloadException) as caught:
            instagram_profile.resolve_profile(self.context, "alice")
        self.assertIs(caught.exception, error)
        self.search.assert_called_once()
        self.profile_query.assert_called_once()


if __name__ == "__main__":
    unittest.main()
