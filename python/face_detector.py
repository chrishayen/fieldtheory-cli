"""Fixed-contract SCRFD-10GF decoding and suppression.

Postprocessing follows InsightFace's SCRFD implementation (MIT, Jia Guo / DeepInsight):
https://github.com/deepinsight/insightface/blob/master/python-package/insightface/model_zoo/scrfd.py
"""
import cv2
import numpy as np


def suppress(boxes, scores, threshold=0.4):
    order = np.argsort(-scores, kind='stable')
    keep = []
    while order.size:
        first = order[0]
        keep.append(int(first))
        rest = order[1:]
        overlap_min = np.maximum(boxes[first, :2], boxes[rest, :2])
        overlap_max = np.minimum(boxes[first, 2:], boxes[rest, 2:])
        intersection = np.prod(np.maximum(overlap_max - overlap_min + 1, 0), axis=1)
        areas = np.prod(boxes[:, 2:] - boxes[:, :2] + 1, axis=1)
        union = areas[first] + areas[rest] - intersection
        order = rest[intersection / np.maximum(union, 1e-8) <= threshold]
    return keep


def decode(outputs, size=640, threshold=0.6):
    if len(outputs) != 9:
        raise ValueError('Expected the verified SCRFD detector with nine outputs')
    boxes, scores, landmarks = [], [], []
    for level, stride in enumerate((8, 16, 32)):
        confidence = outputs[level].reshape(-1)
        selected = np.flatnonzero(confidence >= threshold)
        centers = np.stack(np.mgrid[:size // stride, :size // stride][::-1], axis=-1).reshape(-1, 2).repeat(2, axis=0) * stride
        distances = outputs[level + 3].reshape(-1, 4)[selected] * stride
        center = centers[selected]
        boxes.append(np.concatenate([center - distances[:, :2], center + distances[:, 2:]], axis=1))
        landmarks.append(outputs[level + 6].reshape(-1, 5, 2)[selected] * stride + center[:, None, :])
        scores.append(confidence[selected])
    boxes, scores, landmarks = np.concatenate(boxes), np.concatenate(scores), np.concatenate(landmarks)
    keep = suppress(boxes, scores)
    return boxes[keep].astype(np.float32), landmarks[keep].astype(np.float32), scores[keep]


class FaceDetector:
    def __init__(self, session, size=640):
        self.session, self.size = session, size
        self.input_name = session.get_inputs()[0].name

    def detect(self, frame):
        height, width = frame.shape[:2]
        scale = self.size / max(width, height)
        resized = cv2.resize(frame, (max(1, int(width * scale)), max(1, int(height * scale))))
        canvas = np.zeros((self.size, self.size, 3), dtype=np.uint8)
        canvas[:resized.shape[0], :resized.shape[1]] = resized
        blob = cv2.dnn.blobFromImage(canvas, 1 / 128.0, (self.size, self.size), (127.5, 127.5, 127.5), swapRB=True)
        outputs = self.session.run(None, {self.input_name: blob})
        boxes, landmarks, scores = decode(outputs, self.size)
        return boxes / scale, landmarks / scale, scores
