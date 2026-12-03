import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'python'))
from face_groups import FaceGroups, unit_vector
from bookmark_faces import index_assets


def feature(axis):
    vector = np.zeros(512)
    vector[axis] = 1
    return vector


class FaceGroupTests(unittest.TestCase):
    def test_matches_variations_and_preserves_ids_after_reload(self):
        groups = []
        matcher = FaceGroups(groups)
        first = matcher.assign(feature(0))
        self.assertEqual(matcher.assign(feature(0) + feature(1) * 0.2), first)
        second = matcher.assign(feature(2))
        self.assertNotEqual(first, second)
        reloaded = FaceGroups(json.loads(json.dumps(groups)))
        self.assertEqual(reloaded.assign(feature(0)), first)

    def test_distinct_faces_in_a_frame_cannot_share_an_id(self):
        matcher = FaceGroups([])
        first = matcher.assign(feature(0))
        self.assertNotEqual(matcher.assign(feature(0), {first}), first)

    def test_ambiguous_match_remains_unassigned_without_creating_groups(self):
        groups = [{'id': 'a', 'samples': [feature(0).tolist()]}, {'id': 'b', 'samples': [feature(1).tolist()]}]
        matcher = FaceGroups(groups)
        for _ in range(5):
            self.assertIsNone(matcher.assign(feature(0) + feature(1)))
        self.assertEqual(len(groups), 2)

    def test_exact_repeated_face_does_not_fragment_between_nearby_groups(self):
        near = unit_vector(feature(0) + feature(1) * 0.2)
        groups = [{'id': 'first', 'samples': [feature(0).tolist()]}, {'id': 'near', 'samples': [near.tolist()]}]
        matcher = FaceGroups(groups)
        for _ in range(5):
            self.assertEqual(matcher.assign(feature(0)), 'first')
        self.assertEqual(len(groups), 2)

    def test_rejects_invalid_features(self):
        for values in ([1, 2], np.zeros(512), np.full(512, np.nan)):
            with self.assertRaises(ValueError):
                unit_vector(values)


class WorkerTests(unittest.TestCase):
    def test_removed_sources_lose_assignments_and_unreferenced_groups(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'kept.jpg'
            file.write_bytes(b'photo')
            info = file.stat()
            index = {'groups': [{'id': 'kept', 'samples': [feature(0).tolist()]},
                                {'id': 'removed', 'samples': [feature(1).tolist()]}],
                     'assets': {str(file): {'status': 'complete', 'groupIds': ['kept'],
                                           'fingerprint': f'{info.st_size}:{info.st_mtime_ns}'},
                                'excluded-source.jpg': {'status': 'complete', 'groupIds': ['removed']}}}
            result = index_assets([{'path': str(file)}], index, object(), lambda value: None)
            self.assertEqual(result['processed'], 0)
            self.assertEqual(index['total'], 1)
            self.assertEqual(list(index['assets']), [str(file)])
            self.assertEqual([group['id'] for group in index['groups']], ['kept'])

    def test_checkpoints_follow_elapsed_time_and_always_save_final_progress(self):
        jobs = [{'path': f'photo{number}.jpg'} for number in range(1, 5)]
        clock = [0]

        def encoded(jobs, *_args):
            for job in jobs:
                clock[0] += 15
                yield Path(job['path']), 'fingerprint', [], None

        index = {'groups': [], 'assets': {}}
        saved = []
        with patch('bookmark_faces.monotonic', side_effect=lambda: clock[0]), \
                patch('bookmark_faces.encoded_assets', side_effect=encoded):
            index_assets(jobs, index, object(), lambda value: saved.append(len(value['assets'])))
        self.assertEqual(saved, [2, 4, 4])

    def test_parallel_encoding_is_bounded_and_preserves_archive_matching_order(self):
        with tempfile.TemporaryDirectory() as directory:
            files = [Path(directory) / f'{number}.jpg' for number in range(8)]
            for file in files:
                file.write_bytes(b'photo')
            lock = threading.Lock()
            active = peak = 0

            class Encoder:
                def frames(self, file):
                    nonlocal active, peak
                    with lock:
                        active += 1
                        peak = max(peak, active)
                    try:
                        time.sleep(0.02 if int(file.stem) % 2 else 0.04)
                        yield int(file.stem) % 2
                    finally:
                        with lock:
                            active -= 1

                def encode(self, frame):
                    return [feature(frame)]

            index = {'groups': [], 'assets': {}}
            jobs = [{'path': str(file)} for file in files]
            result = index_assets(jobs, index, Encoder(), lambda value: None, workers=4)
            self.assertEqual(result['processed'], 8)
            self.assertGreater(peak, 1)
            self.assertLessEqual(peak, 4)
            ids = [index['assets'][str(file)]['groupIds'][0] for file in files]
            self.assertEqual(len(set(ids)), 2)
            self.assertEqual(ids[0::2], [ids[0]] * 4)
            self.assertEqual(ids[1::2], [ids[1]] * 4)
            limited = {'groups': [], 'assets': {}}
            self.assertEqual(index_assets(jobs, limited, Encoder(), lambda value: None, limit=3, workers=4)['processed'], 3)

    def test_unchanged_and_no_face_assets_are_cached_while_failures_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'photo.jpg'
            file.write_bytes(b'photo')
            index = {'groups': [], 'assets': {}}
            calls = []

            class Encoder:
                def frames(self, file):
                    calls.append(file)
                    yield None

                def encode(self, frame):
                    return []

            jobs = [{'path': str(file)}]
            first = index_assets(jobs, index, Encoder(), lambda value: None)
            self.assertEqual(first['processed'], 1)
            self.assertEqual(index['assets'][str(file)]['groupIds'], [])
            self.assertEqual(index_assets(jobs, index, Encoder(), lambda value: None)['processed'], 0)
            self.assertEqual(len(calls), 1)
            index['assets'][str(file)]['status'] = 'failed'
            self.assertEqual(index_assets(jobs, index, Encoder(), lambda value: None)['processed'], 1)

    def test_caption_conflicts_clear_a_name_and_multi_person_files_supply_no_name(self):
        from face_names import update_names
        index = {'groups': [{'id': 'a', 'name': None}], 'assets': {
            'one': {'groupIds': ['a'], 'hint': {'name': 'Alex Rivera', 'evidence': 'one'}},
            'multi': {'groupIds': ['a', 'b'], 'hint': {'name': 'Someone Else', 'evidence': 'multi'}},
        }}
        update_names(index)
        self.assertEqual(index['groups'][0]['name'], 'Alex Rivera')
        index['assets']['two'] = {'groupIds': ['a'], 'hint': {'name': 'Taylor Chen', 'evidence': 'two'}}
        update_names(index)
        self.assertIsNone(index['groups'][0]['name'])
        self.assertEqual(index['groups'][0]['conflictingNames'], ['Alex Rivera', 'Taylor Chen'])

    def test_worker_limit_and_failure_isolation(self):
        with tempfile.TemporaryDirectory() as directory:
            files = [Path(directory) / name for name in ('first.jpg', 'second.jpg')]
            for file in files:
                file.write_bytes(b'photo')

            class Encoder:
                def frames(self, file):
                    if file.name == 'first.jpg':
                        raise ValueError('bad image')
                    yield None

                def encode(self, frame):
                    return [feature(0)]

            index = {'groups': [], 'assets': {}}
            jobs = [{'path': str(file)} for file in files]
            result = index_assets(jobs, index, Encoder(), lambda value: None, limit=1)
            self.assertEqual((result['processed'], result['failed']), (1, 1))
            self.assertEqual(index['assets'][str(files[0])]['status'], 'failed')
            result = index_assets(jobs, index, Encoder(), lambda value: None)
            self.assertEqual((result['processed'], result['failed']), (2, 1))
            self.assertEqual(len(index['assets'][str(files[1])]['groupIds']), 1)


if __name__ == '__main__':
    unittest.main()
