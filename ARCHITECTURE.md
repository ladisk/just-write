# just-write: architecture (draft)

## Overview

Three parts:

1. **Web app** (TypeScript). The same code runs on the iPad, the laptop and later Android.
   It draws, stores notes on the device and works offline.
2. **Server** on the VPS (Python). It stores all notes, syncs them between devices and
   passes live strokes between screens.
3. **Saber import**: a one-time script that converts all Saber notes.

## Notes are logs of changes

A note is not saved as a picture or a list of current strokes. It is saved as a list of
changes ("operations"), in order:

- add a stroke (its points, tool, colour, width)
- delete strokes
- move or recolour strokes (lasso)
- add a page, set a page background (blank, lined, grid, a PDF page, an image)

The current note is what we get when we apply all operations. Every operation has an id
made of the device id and a counter, so two devices never make the same id.

We use this one mechanism for four things:

- **Sync**: each device tells the server the last counter it has from every device. The
  server sends what is missing, and the device sends its own new operations. Operations
  from two devices do not conflict: they add or remove strokes by id.
- **Live sharing**: the same operations go to the other screens at once. The points of a
  stroke that is still being drawn go too, but are not saved; the finished stroke is saved
  as one "add" operation.
- **Undo**: an undo is a new operation (for example "delete stroke X"), so it also syncs.
- **History**: nothing is ever overwritten, so older states of a note can be shown.

A note that is opened often gets a snapshot (the current strokes in one file), so it loads
without replaying everything.

## Files

On the server, one folder per note:

```
notes/<folder>/<note-id>/
  note.json          title, page kind (A4 pages or infinite), created, changed
  ops/<device>.jsonl operations from that device, one per line, append only
  snapshot.json      current state, made from the operations
  assets/<sha256>    PDFs and images, named by their content
```

Each device writes only its own file, so two devices never write the same file. The format
is plain JSON lines and is documented in the repo.

## Web app

- **Ink and scrolling**: our own drawing code, as in the test page. The live stroke is drawn
  directly in the pen event. Finished content is kept as cached tiles, so a scroll only copies
  pictures. Strokes are found through a grid index, so full notes stay fast.
- **Menus and the notes list**: a small UI library (Preact or Svelte). It is used only for
  menus, never for the ink.
- **Offline**: the app's files are cached by the browser (service worker), and notes are
  stored in the browser's database (IndexedDB). Changes are kept and sent when the device
  is online again.
- **PDF**: pdf.js shows PDF pages as backgrounds. pdf-lib makes the PDF export: the original
  PDF pages plus the strokes as vectors, so they stay sharp when zoomed.
- **Laptop**: the same web app, installed from Chrome as an app (its own window, its own
  icon). A wrapper (Electron or Tauri) only if we later need something a browser can't do.

## Server

- Python, Starlette + uvicorn (a small async web server), run with uv as a systemd service.
- One connection per device (a WebSocket = a two-way connection that stays open), used for
  both sync and live sharing.
- It serves the web app itself.
- Backup: the notes folder goes into a regular backup of the VPS.

## Lectures

- On the iPad, "Present" makes the note live. The laptop opens the same note and follows
  the iPad's view (page, scroll, zoom), as in the test. The laser pointer is sent live
  but not saved.

## Saber import

A Python script reads Saber's files (`.sbn2`, binary JSON), converts strokes, colours,
highlighter, pages and PDF backgrounds, and writes our note folders with the same folder
structure. Run it once, then check a few notes side by side.

## Order of work

1. Note format, operations, storage in the browser, the notes list.
2. Server: sync and live sharing in one connection. Login.
3. Tools: highlighter, eraser, lasso, shapes, laser, colours, copy between notes.
4. Pages: lined and grid, infinite canvas.
5. Saber import.
6. PDF export, then PDFs and images as backgrounds.

## Decisions (2026-12-04)

- **Access**: public HTTPS address (Tailscale Funnel on the VPS), no Tailscale on the iPad.
  The app's own files are public; every note and live message needs a device key. A key is
  256 random bits, made on the server (`npm run key -- <device name>`), which prints a setup
  link `https://…/#key=…`. The device opens the link once and keeps the key.
- **Server**: TypeScript on Node (not Python), so the app and the server share the format code.
- **Backup**: later.

## First version

In: notes list (create, rename, delete), A4 pages that grow, pen (black, blue, red, green),
highlighter, stroke eraser, undo/redo, finger gestures, offline storage, sync, live
Present/Follow, installable on the iPad home screen.

Later: lasso, shapes, laser, copy between notes, folders, infinite canvas, lined/grid pages,
Saber import, PDF export, PDF and image backgrounds.

## Protocol (first version)

One WebSocket per device: `wss://<host>/api/ws`. Messages are JSON objects with a `t` field.
The first message must be `{t: "auth", key}`; the server closes the connection on a bad key.

Operation (saved):

```
{ id: "<device>:<n>", t: "add",  stroke: { tool: "pen"|"hl", color: "#rrggbb", w: 1.6, p: [x, y, ...] } }
{ id: "<device>:<n>", t: "del",  ids: ["<stroke op id>", ...] }
{ id: "<device>:<n>", t: "undel", ids: [...] }     // undo of a delete
```

Coordinates are in pt (A4 page = 595 x 842), rounded to 0.01. Page i starts at
y = 24 + i * (842 + 24).

Client to server:

- `{t: "list"}`: server answers `{t: "notes", notes: [meta, ...]}`.
- `{t: "meta", note, title?, deleted?}`: create or change a note; the server sends the new
  meta to all devices.
- `{t: "open", note, have: {device: n}}`: the server answers `{t: "ops", note, ops: [...]}` with
  every op whose counter is above `have` for its device, and the device joins the live room
  of that note.
- `{t: "ops", note, ops: [...]}`: new ops; the server appends them, answers `{t: "ack", note, ids}`
  and passes them to the other devices in the room.
- `{t: "live", note, m}`: not saved; passed to the others in the room. `m` is
  `{t: "b"|"p"|"e", id, p}` (stroke being drawn) or `{t: "v", x0, y0, w, h}` (view).
- `{t: "ping", at}`: answered with `{t: "pong", at}`.

Server files: `data/notes/<note>/note.json`, `data/notes/<note>/ops/<device>.jsonl`,
`data/keys.json`.
