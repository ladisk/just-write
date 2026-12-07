# OneNote import

Turns a OneNote page, printed to PDF, into a just-write note with real strokes:
you can erase, recolour and lasso them. The page is split into A4 pages at the
biggest gaps between blocks of writing.

What comes over: ink in its colours (one even width per stroke, no pressure),
highlighter as highlighter strokes, the page title and date. Typed text,
pictures and the ruled or grid background of the page do not.

Both kinds of PDF work: printed from the browser (the ink is lines; the
printed sheets overlap and strokes on two sheets are kept once) and exported
from OneNote desktop (pressure strokes are filled outlines; we use the line
through the middle of each outline, with its typical width).

## 1. Export

In OneNote, print the page to PDF (web: Print, then "Save as PDF"; desktop:
File > Export > Page > PDF). Give each file its own name.

## 2. Convert

```bash
uv run tools/onenote-import/onenote_import.py ~/Downloads/PAGE.pdf --folder "VD/9 - nosilec"
```

Options: `--title`, `--date "YYYY-MM-DD HH:MM"`, `--width 0.75` (factor on pen
widths; use `--width 1` for desktop exports, their lines are thin already),
`--no-fit` (keep the size of small writing in a desktop export),
`--out onenote-out`. It prints the new note id; the note is in
`onenote-out/<id>/`. Check it with the app's validation:

```bash
npx tsx tools/onenote-import/check.ts onenote-out/<id>/ops/onenote.jsonl
```

## 3. Upload

The server reads notes from disk at start, so copy the note, add a new folder
to `folders.json` if it should show while empty, and restart:

```bash
cd onenote-out
tar -c <id> | ssh -o HostKeyAlias=46.225.36.54 root@100.83.199.89 "set -e; /usr/local/sbin/just-write-backup; \
  cd /var/lib/just-write/notes && tar -x --no-same-owner && chown -R justwrite:justwrite <id> && \
  systemctl restart just-write && systemctl is-active just-write"
```

Reload the app to see the note.
