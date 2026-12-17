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
  Each frame renders new tiles for at most 6 ms; a tile not ready yet is drawn as its page
  background (white and its lines) and gets its ink a frame or two later, so a pan never shows
  grey on a page. When the view is still, and in time left over in a frame, the ring of tiles
  just outside the screen is rendered, so a pan mostly finds its tiles ready. Nothing of this runs
  while the pen is down.
- **Smooth handwriting** (`client/curve.ts`): Safari gives a pen's points on whole CSS pixels and
  repeats some, so raw strokes are a staircase, and the hand's tremor shows. The points are
  cleaned as they come (repeats and A, B, A back-steps dropped) and smoothed along the stroke with a
  Gaussian 2.5 screen px wide; the window is cut to the same length on both sides, so the ends stay
  where the pen touched and lifted. The live stroke is drawn from the settled points, about 5 px
  behind the pen. When the pen lifts, Ramer–Douglas–Peucker keeps the points needed to stay within
  0.5 px (a fifth to a tenth of the raw ones), and that is what is saved. Every stroke (old ones
  and Saber's too) is drawn, on screen and in the PDF, as a smooth curve through its points; a turn
  sharper than 80° stays a corner, so shapes and cusps stay sharp. The switch "Smooth handwriting"
  (per device, `jw-smooth`, read when a stroke starts) turns smoothing off: the Smoother passes the
  raw points through, and the stroke is saved unsimplified.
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
  256 random bits, made on the server. A device gets it by pairing (a one-time code from the
  admin page, see "Users, sharing and the admin page"), or from a setup link
  `https://…/#key=…` printed by `npm run key -- <device name>`. The device keeps the key.
- **Server**: TypeScript on Node (not Python), so the app and the server share the format code.
- **Backup**: later.

## First version

In: notes list (create, rename, delete), A4 pages that grow, pen (black, blue, red, green),
highlighter, stroke eraser, undo/redo, finger gestures, offline storage, sync, live
Present/Follow, installable on the iPad home screen.

Second round: lasso (select, move, delete, recolour, copy), copy and paste between notes (an
app clipboard in localStorage), shapes (line, arrow, rectangle, circle/ellipse, saved as
ordinary strokes), laser pointer, nested folders, blank/lined/grid/dot pages, infinite canvas.

Later: Saber import, PDF export, PDF and image backgrounds.

## Protocol

One WebSocket per device: `wss://<host>/api/ws`. Messages are JSON objects with a `t` field.
The first message must be `{t: "auth", key}`; the server closes the connection on a bad key.

Operation (saved):

```
{ id: "<device>:<n>", t: "add",  stroke: { tool: "pen"|"hl", color: "#rrggbb", w: 1.6, p: [x, y, ...], dash?: "dash"|"dot"|"dashdot", gap?: 0.5..4 } }
{ id: "<device>:<n>", t: "del",  ids: ["<item op id>", ...] }
{ id: "<device>:<n>", t: "undel", ids: [...] }     // undo of a delete
{ id: "<device>:<n>", t: "move", ids: [...], dx, dy }        // lasso move; undo = move by -dx, -dy
{ id: "<device>:<n>", t: "recolor", ids: [...], color: "#rrggbb" }   // undo = recolor to the old colours
{ id: "<device>:<n>", t: "xform", ids: [...], m: [a, b, c, d, e, f] }  // resize, rotate, mirror; undo = the inverse matrix
{ id: "<device>:<n>", t: "style", ids: [...], w?: 2.5, dash?: "dash"|"dot"|"dashdot"|null, gap?: 0.5..4|null }   // undo = style to the old values
{ id: "<device>:<n>", t: "img",  img: { asset: "<sha256>", x, y, w, h, tint?: "#rrggbb" } }   // an image item; with tint, only its alpha counts and it is drawn in that colour (shown mapped for Dark); recolor sets it
{ id: "<device>:<n>", t: "page", page: i, h?: number|null, bg?: { asset: "<sha256>", n }|null }
```

An item is a stroke (`add`) or an image (`img`); `del`, `undel`, `move`, `recolor`, `xform` and
`style` refer to items by the id of the op that added them.

Stroke `dash` is the line type: `"dash"` (dashed), `"dot"` (dotted), `"dashdot"` (centerline);
absent means solid, and an unknown value is drawn solid. The pattern depends on the width w, with
u = max(w, 1), in pt: dash [4u, 3u], dot [0.01, 2.5u], dashdot [4u, 2.5u, 0.01, 2.5u] (dash, gap,
...; round caps, so a dash looks w longer). The same pattern is used on screen and in the PDF.
Stroke `gap` (0.5 to 4, rounded to 0.1, absent = 1) is a factor on the gaps of the pattern only;
the dash lengths stay. `style` with `gap: null` sets it back to the default.

`xform` maps the points of each stroke with the affine matrix m: x' = a x + c y + e,
y' = b x + d y + f (the order of the canvas `setTransform`). The line width does not change. An
image keeps its sides upright: it takes the bounds of its mapped corners. The matrix must not be
flat (|a d - b c| > 1e-9). `style` sets the width and the line type of strokes (`dash: null` =
solid); fields that are absent stay as they are.

The result does not depend on the order in which ops arrive:

- An item is visible when its del count minus its undel count is not positive.
- Moves add up. Offsets are summed in whole 0.01 pt, so the sum is exact in any order.
- An item with an `xform`: its moves and xforms are applied in id order (below), whatever order
  they arrive in, and the points are rounded to 0.01 pt at the end. Moves between two xforms are
  summed first. An item with moves only gives the same points as before `xform` existed.
- For `recolor`, for each field of `style` and for each field of `page`, the op that is last in id order wins: higher
  counter `n` first, then the device name. A device raises its counter above every op it
  receives, so a later change gets a higher counter.
- An op of an unknown type is recorded as seen and otherwise ignored, so an older app keeps
  working when a newer one writes new kinds of ops. (The first-version reducer does not do
  this: it reads an unknown op with `ids` as `undel` and fails on one without `ids`. Update
  all devices together.)

Coordinates are in pt, rounded to 0.01. On a note with A4 pages, all pages are 595 pt wide;
page i is 842 pt high unless a `page` op sets `h`. Page i starts at
y = 24 + sum over j < i of (h_j + 24), so with no `page` ops page i starts at
y = 24 + i * (842 + 24). There is always one empty page after the last page with ink, and at
least as many pages as `page` ops name. On an infinite canvas the same coordinates are used
without pages.

Page structure (inserted and deleted pages):

```
{ id: "<device>:<n>", t: "pgins", after: "<page id>" }     // a new empty page after that page
{ id: "<device>:<n>", t: "pgdel", pages: ["<page id>", ...] }
{ id: "<device>:<n>", t: "pgundel", pages: [...] }         // undo of a page delete
add and img may have pg: "<page id>"                       // the item is on an inserted page
```

- A page id is `"#i"` for base page i (the pages above, in the coordinates above) or the op id
  of a `pgins` op. Base page ids go up to `#9999`.
- Page order: base pages in order; after each page come the pages inserted after it, newest
  (highest id) first, each followed by its own inserted pages (depth first). The order is a
  pure function of the set of `pgins` ops, so it does not depend on arrival order.
- A page is deleted when its `pgdel` count minus its `pgundel` count is positive (as for items).
  Delete page also sends a `del` of the items on the page; clear page sends only the `del`.
- An item belongs to its `pg` page, or else to the base page that holds its first point. An
  item on a deleted page, or with a `pg` that names no `pgins` op, is not shown.
- Items on an inserted page are stored at y = -100000 + (y below the page top). A base page item
  keeps its coordinates.
- Pages are shown in page order with a 24 pt gap; deleted pages take no space. Each page is
  shifted on screen by (its shown top) minus (its stored top), and every item on it moves with
  it. Ops (`move`, `xform`) hold stored coordinates; the app converts. A stroke moved onto
  another page is re-added there (`add` of a copy and `del` of the old one) when it crosses into
  or out of an inserted page.
- The trailing page rule counts inserted pages as written, so one empty page follows the last
  page with ink or the last inserted page. Base pages past the last written one take their
  stored top relative to the end of the shown pages, so writing on a new page never shifts other
  pages.
- A note without `pgins` or `pgdel` ops looks exactly as before.

An app without page structure ignores `pgins`, `pgdel` and `pgundel` (unknown ops) and reads the
`pg` field as absent. It applies the `del` ops of delete and clear page, so deleted ink is gone
there too. It does not show inserted or duplicated pages or their ink (that ink is far above the
first page). A deleted base page shows as an empty page. Ink on base pages below an inserted page
appears one page higher than in the new app.

An `img` item is drawn beneath the ink, stretched to its rectangle. The `bg` field of `page` (page
`n`, 0-based, of a PDF) is defined, but the app does not load PDFs yet: it shows a blank page.

Assets (image files) live at `data/notes/<note>/assets/<sha256>` (raw bytes, file name =
lowercase hex sha256 of the content). They go over HTTP, never over the WebSocket; live sharing
sends only the `img` op:

- `PUT api/assets/<note>/<sha256>` with `Authorization: Bearer <device key>` and the file as the
  body. `Content-Type` must be `image/jpeg`, `image/png`, `image/webp`, `image/gif` or
  `application/pdf` and match the file's first bytes; at most 10 MB; the sha256 of the body must
  be the name. Answers 201 (stored), 204 (already there), 400 (sha256 wrong), 401 (key), 404 (no
  such note yet, or a note the device's user may not read: the device tries again later), 403
  (the note is shared read-only), 413 (too large), 415 (type).
- `GET` (or `HEAD`) `api/assets/<note>/<sha256>` with the same header: the file, or 404 (also for a
  note the user may not read). A file pasted from another note is also found in that note's
  folder, if the user may read that note.

The app scales an image down before it stores it (longest side 2000 px, JPEG quality 0.85, PNG
only with transparency), keeps the files in IndexedDB (`assets`, and the upload queue
`assetOut`), uploads when online, and fetches a file it does not have when an `img` op names it
(again later while the upload of the other device has not arrived).

Note meta (`note.json`):

```
{ id, title, created, changed, deleted?, folder?, pages?, bg?, bgGap?, bgW?, pageNums?, owner? }
```

- `owner`: the user id of the note's owner; absent = `"owner"`, the first user. A note gets the
  user of the device that makes it. To a user who does not own it, the server adds `access`
  (`"read"` or `"write"`) and `ownerName`; these are never stored in `note.json`.

- `deleted`: the note is in the trash since this time (ms). A device sends `deleted: true` and
  the server sets the time (a second delete keeps the first time); `deleted: false` restores
  the note. Older versions wrote `deleted: true`: the server gives those notes the time of its
  start. The server removes a note for good (its folder on disk too) 30 days after `deleted`,
  checked at start and once a day, or when a device asks (`purge`). Nothing else removes a note.
  A restored note is in its old folder again; the folder comes back with it, because the folder
  list includes the folders of notes.
- `folder`: "/"-separated path such as `"VD/vaja 1"`; `""` or missing = top level.
- `pages`: `"a4"` (default) or `"infinite"`.
- `bg`: `"blank"` (default), `"lined"` (lines every 24 pt, the first 24 pt below the page top),
  `"grid"` (20 pt cells) or `"dots"` (dots at the grid points). Lines, grid and dots are
  aligned to the page's top left corner, on an infinite canvas to (0, 0).
- `bgGap`: line spacing of the background, 8 to 80 pt (absent = 24 for lined, 20 for grid and
  dots). The first line is one spacing below the page top.
- `bgW`: line width of the background, 0.25 to 3 pt in steps of 0.25 (absent = 0.5 pt thin
  lines; dots have a diameter of 2 `bgW`, absent = 1 pt).
- `pageNums`: `true` = page numbers at the bottom centre of A4 pages, on screen and in the PDF (absent =
  off). The number is the page's place in the note, so it follows inserted and deleted pages.

Live message `m` (not saved), in addition to the ones below: `{t: "l", id, p: [x, y, ...], ms}`,
points of a laser pointer trail. A screen draws them and fades them out in `ms` milliseconds (the
sender's Settings > Tools > Laser trail; absent = 1000, at most 10000).
`{t: "x", id}`: the stroke being drawn was dropped (a finger stroke that became a pinch or a
two-finger tap); a screen removes it at once. It is followed by `{t: "e", id}`, so older screens,
which ignore `x`, remove it after their usual 10 s wait for the op.

`{t: "n", pins: [{id, x0, y0, x1, y1, x, y, w, c?}, ...], d}`: the pinned areas of the sending
screen. `x0..y1` is the area in page coordinates; `x`, `y`, `w` are the left, top and width of the
window's content (below its head) as fractions of the sender's view (its width, and its height
below the toolbar); the height follows from the aspect of the area; `c: 1` = collapsed. It always
holds all pins, and an empty list removes them. Every screen sends it, when its pins change (a
drag or a resize is throttled to one message per 80 ms; same list, no message); a screen with no
pins sends nothing, and one empty list when it closes the last pin or leaves the note. The server
adds `d`, the sender's device, to `n` and to `v` messages, and keeps the last `v` and the last `n`
of each device per note. A screen that joins a note gets those of the user's other devices at once
(the latest `v` last, so it follows that one); a device's entries go when it leaves the note. A screen with Follow on shows the `n` pins of the device
of the `v` it follows: read-only, no head, buttons or pointer events, at the same place in the
followed view (scaled into this screen's letterboxed copy of it), painted from its own copy of the
note. They go away when the screen turns Follow off, takes the lead by moving its own view, or
follows another device; they are never stored. Collapsed pins are not shown. `pins.ts` loads on a
follower only when the first `n` message with a pin arrives.

A tap on the status dot (list or note, a button named "Screens") opens a menu (`screens.ts`, loaded on the
first tap): the sync state in words, then one row per other connected device of the same user with the note it
has open (title, or "Notes list"). The menu asks `{t: "devices"}`; the server answers `{t: "devices", list:
[{device, note, title}]}`, the screens that moved last first (`moved`: per user, each device's note of its last
`v`), a device's note being the one it moved in, else any it has open. "Open here" turns Follow on and opens
that note, or, already in it, sends `open` again so the server sends the cached views at once. "Show this note
there" (only in a note) sends `{t: "show", device, note}`; if the device is another one of the same user and
the user may read the note, the server sends `{t: "go", note}` to its sockets, and that screen turns Follow on
and opens the note without asking. Offline, the menu shows only the state. A tap that closes the menu does not
open it again (`menuClosedBy`).

The notes list keeps its sort per device in localStorage `jw-sort` (`edit-desc`, `edit-asc`,
`name-asc`, `name-desc`). Search finds folders by their name and notes by their title (every word, in any
order, may also match the folder path; at least one in the name), folded to plain lower-case letters (`fold` in
`shared/ops.ts`: no accents, đ = d, ß = ss), so "Analiticna" finds "Analitična". The whiteboard
is the note with id `whiteboard` (infinite canvas); the list does not show it.

The notes list has a Settings panel (`list-settings.ts` with `settings-panel.css`) and a ⋯ menu on each note row
(`list-note.ts`), both loaded on the first tap. The panel is fixed on the right (360 px; the whole screen under 600 px),
with no backdrop or layer over the page: only its own area takes pointer input, its body scrolls. A stack of screens
(root, then Pens, Palette, Gestures > one gesture, Defaults for notes, Look, Tools, Follow); the header has
"‹ parent", the title and Done; Esc, Done and a route change (`hashchange`) close it, and only one is open. The panel is also
the note's More > Settings: the note passes hooks so its toolbar, palette and dim follow (`device.ts`, `pens.ts`,
`menus.ts`). The maths solver row still opens its dialog (`math-settings.ts`), Help closes the panel and opens the help page. Row changes use the note's own
meta path (`note-meta.ts`: `meta` messages), so other devices see them live. "Export PDF" from
the list calls `Sync.pull`: it sends `open` with the ops the device has, takes the server's `ops`
reply, then sends `close`, so the export has the latest ops without opening the note
(`pdf-export.ts`, shared with the note).

Pen presets are kept per device, not synced: localStorage `jw-pens` holds
`[{id, tool: "pen"|"hl", color, w, dash?, gap?}, ...]`, `jw-pen` the id of the active one and
`jw-recent-colors` up to 8 recently used colours.
The view each note was left at is per device too: localStorage `jw-views` holds `{<note>: {x0, y0, z}}`
(the doc point at the top left under the toolbar and the zoom as a share of the fit-width zoom, so it suits a
rotated or resized screen), written half a second after the view stops and when the note closes, the latest 300
notes. A note opens there; without an entry at the top (fit width or not, as Settings > Defaults says). A followed
screen's view that arrives on open still moves it.
Pinned areas are per device too, never synced (the `n` live message above only shows them to a follower): localStorage `jw-pins` holds
`{<note>: [{id, x0, y0, x1, y1, pg?, dy?, wx, wy, ww, collapsed?}, ...]}` (the area in doc
coordinates; on A4 notes also its page and offset from the page top, so it follows the page; the
window position and width in CSS px).
The floating palette is per device: localStorage `jw-palette` holds `{on, keep, follow, radius,
hand: "left"|"right", tools: ["pen:<preset id>", "shape", "lasso", "eraser", ...]}` and
`jw-palette-pos` its place `{landscape: {x, y}, portrait: {x, y}}` in CSS px.
Other per-device settings in localStorage: `jw-shape` (the last used shape: `line`, `arrow`, `rect`,
`ellipse`), `jw-follow` and `jw-dim` (`on`/`off`; Follow, and whether a follower dims what lies
outside the followed view; both on by default), `jw-zoom-lock` and `jw-pan-lock`.
`jw-page-nums` (`on`/`off`): notes made on this device get `pageNums: true` in their meta.
`jw-logo` (`on`/`off`) and `jw-logo-img` (the picked logo as a PNG data URL, at most 1280 x 160 px): the logo in
the corner of an open note, a plain `<img>` over the canvas (`logo.ts`).
`jw-finger` (`on`/`off`, "Draw with finger"; absent = on until a pen is seen) and `jw-pen-seen`
(`1` once a pen touched this device), `jw-tip-seen` (`1` once the tip about long press and
Help was shown).

Client to server:

- `{t: "auth", key}`: answered with `{t: "auth", ok: true, device, next, user: {id, name}, users}`
  (`users` = the number of users; the app shows names and sharing only when it is above 1) or
  `{t: "auth", ok: false}` and the socket closes.
- `{t: "list"}`: server answers `{t: "folders", folders: [path, ...]}` (the user's folders) and
  `{t: "notes", notes: [meta, ...], full: true}`: the user's notes and those shared with the user.
  With `full`, a device drops the shared notes (those with `access`) that are not in the list.
- `{t: "meta", note, title?, deleted?, folder?, pages?, bg?, bgGap?, bgW?, pageNums?}` (`null` for `bgGap` or `bgW` removes it): create or change a note; the
  server sends the new meta to all devices that may read the note (and the folder list if it
  changed). Only the owner may change a note's meta: to anyone else the server answers
  `{t: "metaDenied", note}`, and the device drops its change and asks for the list again.
- `{t: "folder", act: "add"|"del"|"rename", path, to?, all?}`: make a folder, delete an empty
  folder (no notes that are not deleted, no subfolders), delete a folder with everything in it
  (`all: true`: its subfolders go, its notes go to the trash and keep their folder), or rename
  or move a folder (`to` is the full new path, also in another folder or at the top level; the
  notes and subfolders inside move along; refused if a folder `to` exists). The server answers
  `{t: "folderAck", ok, act, path}` and sends `{t: "folders", ...}` (and the moved notes) to all
  devices. The folder list is every folder in `folders.json`, every folder of a note that is not
  deleted, and their parents.
- `{t: "purge", note}`: delete a note in the trash forever. The server sends
  `{t: "gone", notes: [id, ...]}` to all devices (also after the daily removal); a device then
  removes the note and its ops from its own storage.
- `{t: "open", note, have: {device: n}}`: the server answers `{t: "ops", note, ops: [...]}` with
  every op whose counter is above `have` for its device, and the device joins the live room
  of that note.
- `{t: "ops", note, ops: [...]}`: new ops; the server appends them, answers `{t: "ack", note, ids}`
  and passes them to the other devices in the room. Ops for a note the user may not write in are
  not stored: the answer is `{t: "ack", note, ids: [], denied: [id, ...]}`, and the device drops
  them from its outbox.
- `{t: "live", note, m}`: not saved; passed to the others in the room. `m` is
  `{t: "b"|"p"|"e", id, p}` (stroke being drawn; `b` also has `tool`, `color`, `w`, `dash?` and `gap?`) or
  `{t: "v", x0, y0, w, h}` (view). Strokes and the laser go to every device in the room that may read
  the note, and only from a device that may write in it. Views and pins (`v`, `n`) go only to the
  sender's own user's devices: Follow is between the devices of one user.
- `{t: "shares", kind: "note"|"folder", target}`: the owner asks who a note or folder is shared with.
  Answer: `{t: "shares", kind, target, users: [{id, name}], shares: [{user, mode}]}` (the other
  users, and the shares), or `ok: false` if the asker does not own it or there is one user.
- `{t: "share", act: "set"|"del", kind, target, user, mode?}`: add or change (`mode`: `"read"` or
  `"write"`) or remove a share; answered like `shares`. Devices of the user who gains notes get them
  as `notes`, devices of a user who loses them get `gone`.
- `{t: "ping", at}`: answered with `{t: "pong", at}`.

Server files: `data/notes/<note>/note.json`, `data/notes/<note>/ops/<device>.jsonl`,
`data/folders.json` (folders made explicitly, so empty ones are kept: `{folders: [...], users?:
{<user>: [...]}}`, `folders` are the first user's), `data/keys.json`, and for users and pairing
`data/users.json`, `data/shares.json`, `data/pairing.json`, `data/seen.json` (below).

## Users, sharing and the admin page

One user is the default and needs nothing: without `users.json` there is one user, `owner`, every
device and every note belongs to it, and the app shows no user names and no sharing. Existing data
needs no change.

Files (all in `DATA_DIR`, plain JSON, written to a `.tmp` file and renamed):

- `keys.json`: `{keys: [{name, sha256, created, user?, label?}]}`. `name` is the device id (it is in
  op ids and file names, letters, digits, `-` and `_`); `label` is the name shown on the admin page;
  `user` absent = `owner`. Only the sha256 of a key is stored.
- `users.json`: `{users: [{id, name, created}]}`. `owner` is always there (added in memory when the
  file has none); new users get an id `u` + 10 hex digits.
- `shares.json`: `{shares: [{owner, kind: "note"|"folder", target, user, mode: "read"|"write", created}]}`.
  `target` is a note id or a folder path of the owner.
- `pairing.json`: `{codes: [{sha256, user, expires}]}`: open pairing codes, only their sha256.
- `seen.json`: `{<device>: <ms>}`: when each device was last connected, written at most once a minute.

Access rule (`server/users.ts`, `access()`): the owner of a note owns it. Anyone else needs a share
from the owner: a note share names the note; a folder share covers every note of the owner whose
folder is that path or below it (`A` covers `A` and `A/B`, not `AB`), also notes added later. Write
beats read. A note in the trash is not shared. When the owner renames a folder, its shares follow.

The server checks the rule on every message and request: `list` and every `notes` broadcast (a
user gets only what it may read), `open`, `ops` (write needed), `meta`, `folder` and `purge` (owner
only, on the user's own notes and folders), `live`, `shares` and `share` (owner only), and the asset
`GET`, `HEAD` and `PUT`. Export from the list fetches ops with `open`, so it is checked too. A device
of a user who loses access (share removed, note moved out of a shared folder or into the trash)
gets `gone`, and drops its copy.

In the app, shared notes are in "Shared with me" (top of the notes list, grouped by owner). A note
shared read-only opens with a "Read only" chip; the app makes no ops for it (`setReadOnly` in
`sync.ts`), and the server refuses them anyway. Each user has a whiteboard: id `whiteboard` for
`owner`, `whiteboard-<user id>` for the others. The pairing screen (`pair.ts`) and the sharing
dialogs (`list-share.ts`) are lazy chunks; a single user loads neither.

Pairing: the admin page (or `npm run pair`) makes a code of 8 symbols from a 30-symbol alphabet
without look-alikes (`23456789ABCDEFGHJKMNPQRSTVWXYZ`), shown as `XXXX-XXXX`, valid 10 minutes,
single use, for one user. The QR code holds `PUBLIC_URL#pair=XXXX-XXXX`. The device sends
`POST api/pair {code, name}` and gets `{deviceKey, device, user: {id, name}}`; 400 for a wrong,
used or expired code, 429 when rate limited. The device id is made from the name (`ipad-safari-k3f9`).
Codes and keys are never logged.

Rate limits on `api/pair`: at most 10 attempts per IP in 10 minutes (behind Tailscale Funnel the
IP is the last `X-Forwarded-For` entry, the one the proxy adds). Once more than 20 attempts failed
in 10 minutes (from all IPs), attempts run one at a time, each after a wait of 0.5 s per failure
above 20 (at most 10 s), and at most 20 may wait; more get 429. So about 100 guesses fit in the 10
minutes a code lives (20 free, 20 with growing waits, then one per 10 s), against
30^8 = 6.6 x 10^11 codes: the chance to hit an open code is about 2 x 10^-10 per code. Guessing is
hopeless. The cost: a flood of wrong codes slows
real pairing for up to 10 minutes; `npm run key` still works then.

Admin page (`server/admin.ts`): its own HTTP listener on `127.0.0.1:ADMIN_PORT`, every route under
`/admin/`. The public listener answers 404 for `/admin` and everything under it, and for every
`/api/` path except `api/assets/`, `api/pair` and the WebSocket (`tests/users-server.test.ts`
checks every admin route). Expose it with `tailscale serve` on a tailnet-only port. The
`Tailscale-User-Login` header is shown, never trusted. Changes need the `X-JW-Admin: 1` header and
a JSON body, so a page on another site cannot make them (the browser would ask first, and the
server never allows it); the page has a strict Content-Security-Policy with a nonce.

Security notes: keys are compared as sha256 hashes with `timingSafeEqual`, against every entry, so
the time does not tell which one matched. Note ids, device names and user ids must match
`[A-Za-z0-9_-]{1,64}` before they reach a path; asset names must be 64 hex digits; folder paths
refuse `.` and `..` parts and control characters. Revoke removes the key from `keys.json` (read on
every auth) and closes the device's open sockets.
