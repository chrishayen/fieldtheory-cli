import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'python'))
from people_store import save_index


class PeopleStoreTests(unittest.TestCase):
    def test_checkpoint_preserves_features_and_publishes_only_gallery_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'bookmark-people.json'
            index = {'schemaVersion': 3, 'total': 2, 'updatedAt': 'test', 'groups': [
                {'id': 'face', 'name': 'Alex Rivera', 'samples': [[0.1] * 512], 'nameEvidence': ['bookmark']},
            ], 'assets': {'photo.jpg': {'status': 'complete', 'groupIds': ['face'], 'ambiguous': False,
                                      'fingerprint': '123:456', 'hint': {'name': 'Alex Rivera'}}}}
            save_index(file, index)
            self.assertEqual(json.loads(file.read_text()), index)
            catalog = json.loads((file.parent / 'people-catalog.json').read_text())
            self.assertEqual(catalog, {'schemaVersion': 3, 'total': 2, 'updatedAt': 'test',
                'groups': [{'id': 'face', 'name': 'Alex Rivera'}],
                'assets': {'photo.jpg': {'status': 'complete', 'groupIds': ['face'], 'ambiguous': False}}})
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            self.assertEqual((file.parent / 'people-catalog.json').stat().st_mode & 0o777, 0o600)
            index['assets']['second.jpg'] = {'status': 'failed', 'groupIds': [], 'error': 'unreadable'}
            save_index(file, index)
            self.assertEqual(len(json.loads((file.parent / 'people-catalog.json').read_text())['assets']), 2)
            self.assertEqual(list(file.parent.glob('*.tmp')), [])


if __name__ == '__main__': unittest.main()
