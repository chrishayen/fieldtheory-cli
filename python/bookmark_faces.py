"""Incremental SCRFD/ArcFace worker. Face images and features stay on this machine."""
import argparse
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import signal
import sys
from datetime import datetime, timezone
from time import monotonic

import cv2
import numpy as np

from face_encoder import FaceEncoder
from face_groups import FaceGroups
from face_names import update_names
from people_store import save_index

SCHEMA_VERSION = 3
stopping = False


def stop(_signum, _frame):
    global stopping
    stopping = True


def pending_assets(jobs, index, limit):
    count = 0
    for job in jobs:
        if stopping or (limit is not None and count >= limit):
            return
        file = Path(job["path"])
        try:
            info = file.stat()
            fingerprint = f"{info.st_size}:{info.st_mtime_ns}"
        except OSError:
            fingerprint = None
        previous = index["assets"].get(str(file))
        if fingerprint and previous and previous.get("fingerprint") == fingerprint and previous.get("status") == "complete":
            continue
        count += 1
        yield file, fingerprint


def encoded_assets(jobs, index, encoder, limit, workers):
    def encode(item):
        file, fingerprint = item
        try:
            features = [list(encoder.encode(frame)) for frame in encoder.frames(file)]
            return file, fingerprint, features, None
        except (OSError, ValueError, cv2.error) as error:
            return file, fingerprint, [], str(error)

    # Bound decoded images/features in memory and yield in archive order so
    # concurrent encoding does not change matching order or checkpoint semantics.
    pending = deque()
    with ThreadPoolExecutor(max_workers=workers) as executor:
        try:
            for item in pending_assets(jobs, index, limit):
                pending.append(executor.submit(encode, item))
                if len(pending) >= workers * 2:
                    yield pending.popleft().result()
                if stopping:
                    return
            while pending and not stopping:
                yield pending.popleft().result()
        finally:
            for future in pending:
                future.cancel()


def index_assets(jobs, index, encoder, save, limit=None, workers=1):
    index['total'] = len(jobs)
    eligible = {job['path'] for job in jobs}
    index['assets'] = {file: asset for file, asset in index['assets'].items() if file in eligible}
    referenced = {group_id for asset in index['assets'].values() for group_id in asset.get('groupIds', [])}
    index['groups'][:] = [group for group in index['groups'] if group['id'] in referenced]
    groups = FaceGroups(index["groups"])
    hints = {job['path']: job.get('hint') for job in jobs}
    for file, asset in index['assets'].items():
        if file in hints:
            asset['hint'] = hints[file]
    def checkpoint():
        update_names(index)
        index['updatedAt'] = datetime.now(timezone.utc).isoformat()
        save(index)
    processed = failed = 0
    last_checkpoint = monotonic()
    for file, fingerprint, frames, error in encoded_assets(jobs, index, encoder, limit, workers):
        if stopping:
            break
        key = str(file)
        file_failed = False
        try:
            if error:
                raise ValueError(error)
            ids = set()
            ambiguous = False
            for features in frames:
                frame_ids = set()
                for feature in features:
                    group_id = groups.assign(feature, frame_ids)
                    if group_id is None:
                        ambiguous = True
                    else:
                        frame_ids.add(group_id)
                        ids.add(group_id)
            if stopping:
                break
            index["assets"][key] = {"fingerprint": fingerprint, "status": "complete", "groupIds": sorted(ids), "ambiguous": ambiguous, "hint": hints.get(key)}
        except (OSError, ValueError, cv2.error) as error:
            failed += 1
            file_failed = True
            index["assets"][key] = {"status": "failed", "groupIds": [], "error": str(error)}
        processed += 1
        if processed % 25 == 0 or file_failed:
            print(f"Face recognition: {processed} files, {failed} failed", file=sys.stderr, flush=True)
        # Bound recovery time without repeatedly pausing a large archive to save it.
        if monotonic() - last_checkpoint >= 30:
            checkpoint()
            last_checkpoint = monotonic()
    checkpoint()
    return {"processed": processed, "failed": failed, "interrupted": stopping, "groups": len(index["groups"])}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", type=Path, required=True)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--input", type=Path)
    parser.add_argument("--index", type=Path)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--workers", type=int, default=min(4, os.cpu_count() or 1))
    args = parser.parse_args()
    if args.workers < 1:
        parser.error("--workers must be positive")
    cv2.setNumThreads(1)
    encoder = FaceEncoder(args.models, lambda: stopping)
    if args.check:
        encoder.check()
        print("SCRFD + ArcFace CUDA ready")
        return
    if not args.input or not args.index:
        parser.error("--input and --index are required")
    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    index = json.loads(args.index.read_text()) if args.index.exists() else {"schemaVersion": SCHEMA_VERSION, "groups": [], "assets": {}}
    if index.get("schemaVersion") != SCHEMA_VERSION:
        raise ValueError("Unsupported people index version")
    jobs = json.loads(args.input.read_text())
    result = index_assets(jobs, index, encoder, lambda value: save_index(args.index, value), args.limit, args.workers)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
