# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf"]
# ///
"""Turn a OneNote page, printed to PDF, into a just-write note with real strokes.

OneNote (web or desktop, printed from the browser) keeps the ink in the PDF as
stroked polylines. We read them with PyMuPDF, join the printed sheets (which
overlap, so strokes on both sheets are dropped once), split the result into A4
pages at the biggest gaps between blocks of writing, and write the note in the
server's storage format: <out>/<note id>/note.json and ops/onenote.jsonl.

Usage
-----
    uv run tools/onenote-import/onenote_import.py PAGE.pdf --folder "VD/9 - nosilec" [--width 0.75] [--out DIR]

The title and the date come from the page heading in the PDF; --title and
--date ("YYYY-MM-DD HH:MM") override them. See README.md for the upload.
"""
import argparse
import collections
import datetime
import json
import math
import re
import secrets
import sys
from pathlib import Path

import pymupdf

# just-write page layout in pt (shared/ops.ts)
PAGE_H, GAP = 842, 24
MARGIN = 32
HL_MIN_W = 4  # wider strokes are highlighter
MONTHS = {m: i for i, m in enumerate(
    ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
     'September', 'October', 'November', 'December'], 1)}


def page_top(i):
    return GAP + i * (PAGE_H + GAP)


def raw_strokes(page):
    """Stroked polylines of one sheet: (colour, width, [(x, y), ...]), split where a path jumps."""
    out = []
    for d in page.get_drawings():
        if d['type'] != 's':
            continue
        cur = []
        for it in d['items']:
            if it[0] != 'l':
                continue
            a, b = it[1], it[2]
            if cur and (abs(cur[-1][0] - a.x) > .01 or abs(cur[-1][1] - a.y) > .01):
                out.append((d['color'], d['width'], cur))
                cur = []
            if not cur:
                cur.append((a.x, a.y))
            cur.append((b.x, b.y))
        if cur:
            out.append((d['color'], d['width'], cur))
    return out


def sheet_offset(sheets):
    """Vertical step between printed sheets: the shift that maps strokes printed on two sheets onto each other."""
    h = collections.Counter()
    for a, b in zip(sheets, sheets[1:]):
        idx = collections.defaultdict(list)
        for _, _, q in a:
            idx[(len(q), round(q[0][0], 1), round(q[-1][0], 1))].append(q)
        for _, _, q in b:
            for r in idx.get((len(q), round(q[0][0], 1), round(q[-1][0], 1)), []):
                h[round(r[0][1] - q[0][1], 1)] += 1
    return h.most_common(1)[0][0] if h else None


def simplify(pts, tol=0.15):
    """Ramer-Douglas-Peucker with tolerance `tol` pt."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = pts[a], pts[b]
        dx, dy = x2 - x1, y2 - y1
        L = math.hypot(dx, dy) or 1e-9
        best, idx = 0.0, None
        for i in range(a + 1, b):
            x, y = pts[i]
            dd = abs(dy * x - dx * y + x2 * y1 - y2 * x1) / L
            if dd > best:
                best, idx = dd, i
        if idx is not None and best > tol:
            keep[idx] = True
            stack += [(a, idx), (idx, b)]
    return [p for p, k in zip(pts, keep) if k]


def heading(doc):
    """Title and date of the OneNote page: the first lines below the print header on sheet 1."""
    lines = []
    for b in doc[0].get_text('dict')['blocks']:
        for l in b.get('lines', []):
            s = ''.join(x['text'] for x in l['spans']).strip()
            if s and 30 < l['bbox'][1] < 100:
                lines.append((l['bbox'][1], s))
    lines.sort()
    title = lines[0][1] if lines else 'OneNote'
    date = None
    for _, s in lines[1:]:
        m = re.search(r'(\d{1,2})\. (\w+) (\d{4})\s+(\d{1,2}):(\d{2})', s)
        if m and m.group(2) in MONTHS:
            date = datetime.datetime(int(m.group(3)), MONTHS[m.group(2)], int(m.group(1)), int(m.group(4)), int(m.group(5)))
            break
    return title, date


def collect(doc):
    """All strokes in one coordinate system, sheets joined, strokes printed twice dropped once."""
    sheets = [raw_strokes(p) for p in doc]
    off = sheet_offset(sheets) or doc[0].rect.height
    seen, out, dup = set(), [], 0
    for k, sheet in enumerate(sheets):
        for color, w, pts in sheet:
            pts = [(x, y + k * off) for x, y in pts]
            key = (tuple(round(c, 2) for c in color), len(pts), tuple((round(x), round(y)) for x, y in pts[:4]))
            if key in seen:
                dup += 1
                continue
            seen.add(key)
            out.append({'color': '#%02x%02x%02x' % tuple(round(c * 255) for c in color), 'w': w, 'pts': simplify(pts)})
    return out, off, dup


def paginate(strokes):
    """Moves blocks of writing onto A4 pages; a page ends at the biggest gap once it is over half full."""
    use = PAGE_H - 2 * MARGIN
    for s in strokes:
        ys = [y for _, y in s['pts']]
        s['y0'], s['y1'] = min(ys), max(ys)
    strokes.sort(key=lambda s: s['y0'])
    bands = []  # [y0, y1, strokes]: runs of strokes that overlap vertically
    for s in strokes:
        if bands and s['y0'] <= bands[-1][1] + 1:
            bands[-1][1] = max(bands[-1][1], s['y1'])
            bands[-1][2].append(s)
        else:
            bands.append([s['y0'], s['y1'], [s]])
    pages, i = [], 0
    while i < len(bands):
        start, j, best = bands[i][0], i, None
        while j < len(bands) and bands[j][1] - start <= use:
            fill = (bands[j][1] - start) / use
            gap = bands[j + 1][0] - bands[j][1] if j + 1 < len(bands) else 1e9
            score = gap * (1 + 2 * fill)
            if fill > 0.55 and (best is None or score >= best[0]):
                best = (score, j)
            j += 1
        end = best[1] if best else max(i, j - 1)
        pages.append(bands[i:end + 1])
        i = end + 1
    for k, pg in enumerate(pages):
        dy = page_top(k) + MARGIN - pg[0][0]
        for b in pg:
            for s in b[2]:
                s['pts'] = [(x, y + dy) for x, y in s['pts']]
    return len(pages)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('pdf', type=Path)
    ap.add_argument('--folder', default='', help='just-write folder, "/"-separated, e.g. "VD/9 - nosilec"')
    ap.add_argument('--title')
    ap.add_argument('--date', help='YYYY-MM-DD HH:MM')
    ap.add_argument('--width', type=float, default=0.75, help='factor on pen widths (not highlighter), default 0.75')
    ap.add_argument('--out', type=Path, default=Path('onenote-out'))
    a = ap.parse_args()

    doc = pymupdf.open(a.pdf)
    title, date = heading(doc)
    title = a.title or title
    date = datetime.datetime.strptime(a.date, '%Y-%m-%d %H:%M') if a.date else date or datetime.datetime.now()
    strokes, off, dup = collect(doc)
    pages = paginate(strokes)

    nid = 'onenote-' + secrets.token_hex(4)
    ms = int(date.timestamp() * 1000)
    meta = {'id': nid, 'title': title, 'created': ms, 'changed': ms, **({'folder': a.folder} if a.folder else {})}
    d = a.out / nid
    (d / 'ops').mkdir(parents=True)
    (d / 'note.json').write_text(json.dumps(meta, indent=2, ensure_ascii=False) + '\n')
    with open(d / 'ops' / 'onenote.jsonl', 'w') as f:
        for i, s in enumerate(strokes, 1):
            hl = s['w'] >= HL_MIN_W
            stroke = {'tool': 'hl' if hl else 'pen', 'color': s['color'],
                      'w': round(s['w'] * (1 if hl else a.width), 2),
                      'p': [round(v, 2) for xy in s['pts'] for v in xy]}
            f.write(json.dumps({'id': f'onenote:{i}', 't': 'add', 'stroke': stroke}, separators=(',', ':')) + '\n')
    print(f'{nid}: "{title}" {date:%Y-%m-%d %H:%M}, {len(strokes)} strokes ({dup} printed twice, sheet step {off} pt), '
          f'{pages} A4 pages -> {d}', file=sys.stderr)
    print(nid)


if __name__ == '__main__':
    main()
