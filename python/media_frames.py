"""Image decoding and bounded video sampling, independent of recognition models."""
import cv2
import numpy as np


def media_frames(file, stopping=lambda: False):
    if file.suffix.lower() in {'.mp4', '.mov', '.webm', '.m4v', '.gif'}:
        capture = cv2.VideoCapture(str(file))
        try:
            if not capture.isOpened(): raise ValueError('Cannot open video')
            count, read_any = capture.get(cv2.CAP_PROP_FRAME_COUNT), False
            for fraction in (0.1, 0.5, 0.9):
                if stopping(): return
                capture.set(cv2.CAP_PROP_POS_FRAMES, max(0, int(count * fraction)))
                ok, frame = capture.read()
                if ok: read_any = True; yield frame
            if not read_any: raise ValueError('Cannot decode video frames')
        finally: capture.release()
    else:
        if stopping(): return
        frame = cv2.imdecode(np.fromfile(str(file), dtype=np.uint8), cv2.IMREAD_COLOR)
        if frame is None: raise ValueError('Cannot decode image')
        yield frame
