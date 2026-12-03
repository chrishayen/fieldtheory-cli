import sys
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'python'))
from media_frames import media_frames


class MediaFrameTests(unittest.TestCase):
    def test_unicode_images_decode_and_invalid_images_fail(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / '写真.png'
            image = np.full((16, 24, 3), 120, np.uint8)
            file.write_bytes(cv2.imencode('.png', image)[1].tobytes())
            np.testing.assert_array_equal(list(media_frames(file))[0], image)
            self.assertEqual(list(media_frames(file, lambda: True)), [])
            file.write_bytes(b'not an image')
            with self.assertRaisesRegex(ValueError, 'Cannot decode image'): list(media_frames(file))

    def test_video_sampling_is_bounded_and_always_releases_the_decoder(self):
        from unittest.mock import MagicMock
        capture = MagicMock()
        capture.isOpened.return_value = True
        capture.get.return_value = 100
        capture.read.return_value = (True, np.zeros((8, 8, 3), np.uint8))
        with patch('media_frames.cv2.VideoCapture', return_value=capture):
            self.assertEqual(len(list(media_frames(Path('video.mp4')))), 3)
        self.assertEqual([call.args[1] for call in capture.set.call_args_list], [10, 50, 90])
        capture.release.assert_called_once()
        capture.reset_mock()
        with patch('media_frames.cv2.VideoCapture', return_value=capture):
            self.assertEqual(len(list(media_frames(Path('animation.gif')))), 3)
        capture.release.assert_called_once()
        capture.reset_mock(); capture.read.return_value = (False, None)
        with patch('media_frames.cv2.VideoCapture', return_value=capture):
            with self.assertRaisesRegex(ValueError, 'Cannot decode video'): list(media_frames(Path('video.mp4')))
        capture.release.assert_called_once()


if __name__ == '__main__': unittest.main()
