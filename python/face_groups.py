"""Persistent, conservative face matching. No image or network dependencies."""
import uuid

import numpy as np


def unit_vector(values):
    vector = np.asarray(values, dtype=np.float32).reshape(-1)
    norm = np.linalg.norm(vector)
    if vector.size != 512 or not np.isfinite(vector).all() or norm < 1e-6:
        raise ValueError("Expected a finite, nonzero 512-dimensional ArcFace feature")
    return vector / norm


class FaceGroups:
    """Match coherent exemplars; ambiguous faces remain unassigned for review."""

    def __init__(self, groups, threshold=0.50, margin=0.08):
        self.groups = groups
        self.threshold = threshold
        self.margin = margin
        self._centroids = np.asarray([unit_vector(np.mean(g["samples"], axis=0)) for g in groups], dtype=np.float32).reshape(-1, 512)

    def assign(self, feature, excluded=()):
        vector = unit_vector(feature)
        matches = []
        scores = self._centroids @ vector
        exact = []
        for position in np.flatnonzero(scores >= self.threshold):
            group = self.groups[int(position)]
            if group["id"] in excluded:
                continue
            score = float(scores[position])
            similarities = [float(vector @ unit_vector(sample)) for sample in group["samples"]]
            best = max(similarities)
            if best >= 0.999999:
                exact.append(group)
            if best >= self.threshold and min(similarities) >= 0.35:
                matches.append((score, int(position), group))
        # Exact repeated features must not create another ambiguous group on every encounter.
        if exact:
            return exact[0]["id"]
        matches.sort(key=lambda pair: pair[0], reverse=True)
        if matches and (len(matches) == 1 or matches[0][0] - matches[1][0] >= self.margin):
            group = matches[0][2]
            if len(group["samples"]) < 8 and matches[0][0] < 0.95:
                group["samples"].append(vector.tolist())
                self._centroids[matches[0][1]] = unit_vector(np.mean(group["samples"], axis=0))
            return group["id"]
        if matches:
            return None
        group = {"id": uuid.uuid4().hex, "samples": [vector.tolist()], "name": None}
        self.groups.append(group)
        self._centroids = np.vstack([self._centroids, vector])
        return group["id"]
