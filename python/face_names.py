"""Local caption hints are suggestions; conflicting hints never name a face group."""


def update_names(index):
    evidence = {}
    for asset in index['assets'].values():
        hint = asset.get('hint')
        ids = asset.get('groupIds', [])
        if not hint or len(ids) != 1 or asset.get('ambiguous'):
            continue
        names = evidence.setdefault(ids[0], {})
        names.setdefault(hint['name'], set()).add(hint['evidence'])
    for group in index['groups']:
        names = evidence.get(group['id'], {})
        if len(names) == 1:
            group['name'], bookmarks = next(iter(names.items()))
            group['nameEvidence'] = sorted(bookmarks)
        else:
            group['name'] = None
            group['nameEvidence'] = []
        group['conflictingNames'] = sorted(names) if len(names) > 1 else []
