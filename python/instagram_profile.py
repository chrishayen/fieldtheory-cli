"""Resolve an exact Instagram account and verify its identity before downloading."""
import re

import instaloader


def _account_id(value):
    if type(value) not in (str, int) or not re.fullmatch(r"[1-9][0-9]*", str(value)):
        raise ValueError("Instagram account ID must be a positive integer.")
    return str(value)


def _find_profile_id(context, handle):
    """Search once; similar usernames never establish the target's identity."""
    handle = handle.lower()
    matches = set()
    try:
        for candidate in instaloader.TopSearchResults(context, handle).get_profiles():
            if candidate.username == handle:
                # TopSearchResults normalizes the search ID to this field.
                # Validate it before Profile.userid could coerce a bad value.
                matches.add(_account_id(candidate._node["id"]))
    except (KeyError, TypeError, ValueError, AttributeError, AssertionError) as error:
        raise instaloader.BadResponseException(
            "Instagram account search returned malformed profile data.") from error
    if not matches:
        raise instaloader.BadResponseException(
            f"Instagram account search returned no exact match for @{handle}; "
            "profile lookup could not be completed.")
    if len(matches) != 1:
        raise instaloader.BadResponseException(
            f"Instagram account search returned conflicting account IDs for @{handle}.")
    return matches.pop()


def resolve_profile(context, handle, known_id=None):
    if not context.is_logged_in:
        raise instaloader.LoginRequiredException("Instagram profile lookup requires the browser session.")
    handle = handle.lower()
    account_id = _find_profile_id(context, handle) if known_id is None else _account_id(known_id)
    # Search results may contain stale or incomplete profile fields. Resolve
    # fresh information by ID and verify the username before accepting it.
    profile = instaloader.Profile(context, {"id": account_id, "username": handle})
    try:
        _ = profile.full_name
        current_username = profile.username
        current_id = _account_id(profile._node["id"])
    except (KeyError, TypeError, ValueError, AttributeError, AssertionError) as error:
        raise instaloader.BadResponseException("Instagram returned malformed profile information.") from error
    if current_username != handle or current_id != account_id:
        raise ValueError("Instagram account ID no longer matches the requested profile.")
    return profile
