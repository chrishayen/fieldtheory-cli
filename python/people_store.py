"""Atomic recognition checkpoints and a compact, feature-free gallery catalog."""
import json
import os


def save_json(file, value):
    file.parent.mkdir(parents=True, exist_ok=True)
    temporary = file.with_suffix('.tmp')
    with temporary.open('w', encoding='utf-8') as stream:
        os.chmod(temporary, 0o600)
        stream.write(json.dumps(value, ensure_ascii=False, allow_nan=False))
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(file)


def save_catalog(file, index):
    catalog = {
        'schemaVersion': index['schemaVersion'],
        'groups': [{'id': group['id'], 'name': group.get('name')} for group in index['groups']],
        'assets': {file: {key: asset[key] for key in ('status', 'groupIds', 'ambiguous') if key in asset}
                   for file, asset in index['assets'].items()},
        **{key: index[key] for key in ('total', 'updatedAt') if key in index},
    }
    save_json(file.with_name('people-catalog.json'), catalog)


def save_index(file, index):
    save_json(file, index)
    save_catalog(file, index)
