import sys
from pathlib import Path
import unittest
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'python'))
from face_encoder import alignment, LANDMARKS
from face_detector import decode, suppress


class EncoderGeometryTests(unittest.TestCase):
    def test_alignment_recovers_rotation_scale_and_translation(self):
        angle = np.deg2rad(28)
        rotation = np.asarray([[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]])
        points = LANDMARKS @ rotation.T * 2.4 + [23, 41]
        matrix = alignment(points)
        actual = np.column_stack([points, np.ones(5)]) @ matrix.T
        np.testing.assert_allclose(actual, LANDMARKS, atol=1e-4)
        with self.assertRaises(ValueError): alignment(np.zeros((5, 2)))

    def test_scrfd_decodes_the_verified_model_outputs_and_keeps_landmarks_aligned(self):
        counts = [(640 // stride) ** 2 * 2 for stride in (8, 16, 32)]
        outputs = [np.zeros((n, 1), np.float32) for n in counts]
        outputs += [np.ones((n, 4), np.float32) for n in counts]
        outputs += [np.zeros((n, 10), np.float32) for n in counts]
        outputs[0][0] = 0.95
        boxes, points, scores = decode(outputs)
        np.testing.assert_allclose(boxes, [[-8, -8, 8, 8]])
        np.testing.assert_allclose(points, np.zeros((1, 5, 2)))
        np.testing.assert_allclose(scores, [0.95])

    def test_suppression_retains_separate_faces_and_removes_duplicate_detections(self):
        boxes = np.asarray([[0, 0, 10, 10], [1, 1, 9, 9], [50, 50, 60, 60]])
        self.assertEqual(suppress(boxes, np.asarray([0.9, 0.8, 0.7])), [0, 2])


if __name__ == '__main__': unittest.main()
