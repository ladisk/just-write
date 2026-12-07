# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf", "numpy"]
# ///
"""Turn a OneNote page, printed to PDF, into a just-write note with real strokes.

Two kinds of PDF:
- printed from OneNote in the browser: the ink is stroked polylines, and the
  printed sheets overlap (strokes on both sheets are dropped once);
- exported from OneNote desktop (File > Export): pressure strokes are filled
  outlines; we take the line through the middle of each outline as the stroke,
  with the outline's typical width. The page background (ruled or grid lines in
  a light colour) is left out.
We join the sheets, scale the writing to the A4 width if it is small, split the
result into A4 pages at the biggest gaps between blocks of writing, and write
the note in the server's storage format: <out>/<note id>/note.json and
ops/onenote.jsonl.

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

import numpy as np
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


def is_background(color):
    """Ruled and grid lines of the page and the white page itself: light colours."""
    return color is None or min(color) > 0.7


def flatten(items):
    """Points of a path; Bezier curves sampled at 8 points."""
    pts = []
    for it in items:
        if it[0] == 'l':
            a, b = it[1], it[2]
            if not pts:
                pts.append((a.x, a.y))
            pts.append((b.x, b.y))
        elif it[0] == 'c':
            p0, p1, p2, p3 = it[1:5]
            if not pts:
                pts.append((p0.x, p0.y))
            for t in np.linspace(0, 1, 9)[1:]:
                u = 1 - t
                pts.append((u ** 3 * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t ** 3 * p3.x,
                            u ** 3 * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t ** 3 * p3.y))
    return np.array(pts)


def centerline(items):
    """Center line and width of a filled stroke outline. The outline goes out along one side of the
    stroke and back along the other; we split it into two halves of equal length where they lie
    closest together and average them."""
    P = flatten(items)
    if len(P) < 3:
        return None
    seg = np.hypot(*np.diff(np.vstack([P, P[:1]]), axis=0).T)
    per = seg.sum()
    if per < 1e-6:
        return None
    K = int(np.clip(per / 0.5, 8, 400)) // 2
    d = np.r_[0, np.cumsum(seg)]
    Pc = np.vstack([P, P[:1]])
    t = np.linspace(0, per, 2 * K, endpoint=False)
    Q = np.c_[np.interp(t, d, Pc[:, 0]), np.interp(t, d, Pc[:, 1])]
    idx = np.arange(K)
    best = None
    for s in range(0, 2 * K, max(1, K // 60)):
        A, B = Q[(s + idx) % (2 * K)], Q[(s + 2 * K - 1 - idx) % (2 * K)]
        dist = np.hypot(*(A - B).T)
        if best is None or dist.mean() < best[0]:
            best = (dist.mean(), A, B, dist)
    _, A, B, dist = best
    mid = dist[len(dist) // 6: len(dist) - len(dist) // 6] if len(dist) > 6 else dist
    return [tuple(c) for c in (A + B) / 2], max(float(np.median(mid)), 0.2)


def raw_strokes(page):
    """Ink of one sheet: (colour, width, [(x, y), ...]). Stroked paths are split where they jump;
    filled outlines become their center line."""
    out = []
    for d in page.get_drawings():
        if d['type'] == 'f' and not is_background(d.get('fill')) and d['rect'].width < page.rect.width * 0.9:
            r = centerline(d['items'])
            if r:
                out.append((d['fill'], r[1], r[0]))
            continue
        if d['type'] != 's' or is_background(d.get('color')):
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
                lines.append((round(l['bbox'][1]), l['bbox'][0], s))
    lines.sort()
    title = lines[0][2] if lines else 'OneNote'
    date = None
    rest = ' '.join(s for _, _, s in lines[1:4])
    m = re.search(r'(\d{1,2})\.? (\w+),? (\d{4})\s+(\d{1,2}):(\d{2})', rest)
    if m and m.group(2) in MONTHS:
        date = datetime.datetime(int(m.group(3)), MONTHS[m.group(2)], int(m.group(1)), int(m.group(4)), int(m.group(5)))
    return title, date


def collect(doc):
    """All strokes in one coordinate system, sheets joined. Printed sheets overlap by a fixed step
    (strokes printed twice are dropped once); exported sheets do not, and are stacked by their ink."""
    sheets = [raw_strokes(p) for p in doc]
    off = sheet_offset(sheets)
    seen, out, dup, y = set(), [], 0, 0.0
    for k, sheet in enumerate(sheets):
        if not sheet:
            continue
        if off is None:   # exported: this sheet's ink follows the ink above with a small gap
            y0 = min(p[1] for _, _, pts in sheet for p in pts)
            shift = (y + 12 if out else 0) - y0
        else:
            shift = k * off
        for color, w, pts in sheet:
            pts = [(x, yy + shift) for x, yy in pts]
            key = (tuple(round(c, 2) for c in color), len(pts), tuple((round(x), round(yy)) for x, yy in pts[:4]))
            if key in seen:
                dup += 1
                continue
            seen.add(key)
            out.append({'color': '#%02x%02x%02x' % tuple(round(c * 255) for c in color), 'w': w, 'pts': simplify(pts)})
        y = max(p[1] for s in out for p in s['pts'])
    return out, off, dup


def fit_width(strokes, page_w=595, margin=40, max_scale=2.0):
    """Scales small writing (an export shrunk to fit the sheet) up to the A4 width, at most `max_scale`."""
    xs = [x for s in strokes for x, _ in s['pts']]
    x0, x1 = min(xs), max(xs)
    k = min(max_scale, (page_w - 2 * margin) / max(x1 - x0, 1))
    if k <= 1.05:
        return 1.0
    for s in strokes:
        s['pts'] = [(margin + (x - x0) * k, y * k) for x, y in s['pts']]
        s['w'] *= k
    return k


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
    ap.add_argument('--no-fit', dest='fit', action='store_false', help='keep the size of small writing (desktop exports)')
    a = ap.parse_args()

    doc = pymupdf.open(a.pdf)
    title, date = heading(doc)
    title = a.title or title
    date = datetime.datetime.strptime(a.date, '%Y-%m-%d %H:%M') if a.date else date or datetime.datetime.now()
    strokes, off, dup = collect(doc)
    scale = fit_width(strokes) if a.fit and off is None else 1.0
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
    print(f'{nid}: "{title}" {date:%Y-%m-%d %H:%M}, {len(strokes)} strokes ({dup} printed twice, sheet step {off} pt, scale {scale:.2f}), '
          f'{pages} A4 pages -> {d}', file=sys.stderr)
    print(nid)


if __name__ == '__main__':
    main()
