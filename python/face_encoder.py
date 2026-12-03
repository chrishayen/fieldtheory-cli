"""Local SCRFD + ArcFace inference. Only detection and embeddings are evaluated."""
import cv2
import numpy as np

from face_detector import FaceDetector
from media_frames import media_frames

LANDMARKS = np.asarray([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]], dtype=np.float32)


def alignment(points):
    points = np.asarray(points, dtype=np.float64)
    if points.shape != (5, 2) or not np.isfinite(points).all():
        raise ValueError('Expected five finite face landmarks')
    source_mean, target_mean = points.mean(axis=0), LANDMARKS.mean(axis=0)
    source, target = points - source_mean, LANDMARKS - target_mean
    variance = np.mean(np.sum(source ** 2, axis=1))
    if variance < 1e-8:
        raise ValueError('Degenerate face landmarks')
    left, singular, right = np.linalg.svd(target.T @ source / len(points))
    sign = np.asarray([1.0, 1.0 if np.linalg.det(left @ right) >= 0 else -1.0])
    rotation = left @ np.diag(sign) @ right
    scale = np.sum(singular * sign) / variance
    return np.column_stack((scale * rotation, target_mean - scale * rotation @ source_mean)).astype(np.float32)


class FaceEncoder:
    def __init__(self, models, stopping=lambda: False):
        import onnxruntime as ort
        self.stopping = stopping
        if 'CUDAExecutionProvider' not in ort.get_available_providers():
            raise RuntimeError('CUDA ONNX Runtime is required; run ft install people')
        ort.preload_dlls()
        options = ort.SessionOptions()
        options.intra_op_num_threads = options.inter_op_num_threads = 1
        options.log_severity_level = 3
        providers = [('CUDAExecutionProvider', {'gpu_mem_limit': 2 * 1024 ** 3, 'arena_extend_strategy': 'kSameAsRequested'})]
        detector = ort.InferenceSession(str(models / 'det_10g.onnx'), sess_options=options, providers=providers)
        self.recognizer = ort.InferenceSession(str(models / 'w600k_r50.onnx'), sess_options=options, providers=providers)
        if any(session.get_providers()[0] != 'CUDAExecutionProvider' for session in (detector, self.recognizer)):
            raise RuntimeError('The face models could not initialize CUDA')
        self.detector = FaceDetector(detector)
        self.input_name = self.recognizer.get_inputs()[0].name

    def check(self):
        self.detector.detect(np.zeros((640, 640, 3), dtype=np.uint8))
        output = self.recognizer.run(None, {self.input_name: np.zeros((1, 3, 112, 112), dtype=np.float32)})[0]
        if output.shape != (1, 512):
            raise RuntimeError('Unexpected ArcFace embedding shape')

    def frames(self, file):
        yield from media_frames(file, self.stopping)

    def encode(self, frame):
        boxes, landmarks, _scores = self.detector.detect(frame)
        for box, points in zip(boxes, landmarks):
            if min(box[2:] - box[:2]) < 24: continue
            aligned = cv2.warpAffine(frame, alignment(points), (112, 112), borderValue=0)
            blob = cv2.dnn.blobFromImage(aligned, 1 / 127.5, (112, 112), (127.5, 127.5, 127.5), swapRB=True)
            yield self.recognizer.run(None, {self.input_name: blob})[0].reshape(-1).copy()
