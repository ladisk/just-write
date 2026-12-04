# just-write

Handwritten notes in the browser, made for lectures: fast ink on the iPad, and the
laptop on the projector follows the iPad's view live. One web app for the iPad,
the laptop and other devices, with your own server for sync.

## What it does

- **Ink:** pen, highlighter, stroke eraser, lasso (move, recolour, delete, copy),
  shapes (line, arrow, rectangle, ellipse), laser pointer that fades. The live
  stroke is drawn in the pen event itself, so writing feels immediate.
- **Gestures:** the pen draws. One finger scrolls (with momentum), two fingers pan and
  zoom, a two-finger tap undoes, a three-finger tap redoes. With "Draw with finger" (More >
  Settings) one finger draws instead; it is on by itself on a device that has never used a pen
  (a phone, a laptop touch screen) and off once a pen is seen. Your own choice always wins.
- **Phones:** on a narrow screen the toolbar keeps Back, the pens (they scroll sideways), More
  and Follow; the buttons that do not fit are in a row at the top of the More menu. A hand
  button in the toolbar switches "Draw with finger".
- **Button names:** hold any button of the toolbar, the palette or the selection bar to see
  its name (touch screens have no tooltips). More > Help lists every button and gesture.
- **Pages:** A4 pages that grow as you write, or an infinite canvas. Blank, lined,
  grid or dot backgrounds.
- **Page tools:** insert, duplicate, delete and clear pages (all undoable), line
  spacing and width of the background, fit width, reset view, zoom lock and
  up-down scroll.
- **Notes:** folders, copy and paste between notes, PDF export (vector strokes and images).
- **Images:** insert from the More menu (on the iPad: camera, photos or files) or paste
  from the clipboard on a laptop. Scaled down on the device (longest side 2000 px), kept
  offline and uploaded when online; moved, resized and rotated with the lasso.
- **Keyboard shortcuts (laptop):** Ctrl/Cmd+Z undo, Ctrl+Shift+Z or Ctrl+Y redo, Ctrl+C/X/V copy, cut,
  paste, Ctrl+A select all (the page in view, or the whole infinite canvas), Esc clears the selection,
  1 to 9 pick a pen, E eraser, L lasso, S shape, P laser, H highlighter, F Follow, 0 fit width,
  Ctrl+= and Ctrl+- zoom. Listed in Help; the button titles show them.
- **Pinned areas:** "Pin area" (More menu) or "Pin selection" shows part of the note live
  in a small floating window that stays while you scroll and write elsewhere. Drag it,
  resize it, collapse it to a tab on the screen edge, jump to the area. Per device; a screen that follows yours (Follow on) shows them read-only in the same place.
- **Palette (option):** More > Settings > Palette turns on a round button with the
  current tool; a tap opens the tools you chose in a circle around it (two rings when there
  are many). Besides the pens and tools it can hold laser, single shapes, undo, redo, image,
  pin, paste, follow, finger drawing, add page and a colour chooser. Drag it anywhere, or double tap the
  page (double click with a mouse) to bring it there, with its ring open. Fit width is in More > View.
  Second style, More > Settings > Palette > Style > Side bar: a slim column of the same tools on the
  screen edge away from your writing hand (Left or Right), one tap picks; move it with its grip, hide it with its tab.
- **Notes list:** search over all folders (accents ignored), sort, recent notes,
  select several notes to move or delete, move and delete folders, a trash (30
  days, restore), and a whiteboard. A gear button (Settings) opens the settings of this
  device without opening a note: pens, "Draw with finger", the floating palette, dimming,
  Help and the version. Each note has one ⋯ button (Note actions): rename, move,
  delete, A4 pages or infinite canvas, background, and PDF export, which first fetches the
  latest changes from the server (offline it exports what the device has and says so).
- **Live sharing:** open the same note on two devices. New strokes appear on both
  at once. With "Follow" on, a screen also shows the view (page, scroll, zoom) of
  the screen that moved last, and the laser. No video is sent, so it stays sharp
  and fast.
- **Offline and sync:** notes are kept in the browser and work offline. Changes
  sync to the server when the device is online again.
- **Updates:** More > Settings and the end of the notes list show the app version
  and a "Check for update" button. When a new version has loaded, a small "New
  version, tap to reload" chip appears; the app never reloads by itself.
- **Saber import:** converts notes from [Saber](https://github.com/saber-notes/saber),
  folders included.

REQUIREMENTS.md lists what the app must do. ARCHITECTURE.md describes how it
works and the file format.

## How it works

A note is a log of changes (add a stroke, delete strokes, move them, and so on).
Each device writes its own log, so two devices never conflict. The same changes
drive sync, live sharing and undo. The server stores them as plain JSON lines, one
folder per note.

Access: the app files are public, and every note request needs a device key
(256 random bits). The server makes a key and prints a setup link. You open the
link once on the device, and the device keeps the key.

## Install on a device

1. Make a key on the server: `npm run key -- ipad`. This prints a setup link.
2. **iPad:** open the link in Safari. Then tap Share, then **Add to Home Screen**.
   The home-screen app has its own storage, separate from Safari's, so paste the
   setup link into its "not set up" screen once.
   **Laptop:** open the link in Chrome or Brave, then install the app from the
   address bar.
3. To update the app after a deploy, tap "Check for update" (More > Settings or the end
   of the notes list), then "Update ready: Reload". The app also looks for a new
   version when it comes to the front and then shows a reload chip.

## Run locally

Needs Node 22.18 or newer (the server runs the TypeScript files directly).

```sh
npm install
npm run dev                       # server on :8791 plus Vite on :5173 with hot reload
PUBLIC_URL=http://localhost:5173/ npm run key -- laptop   # prints a setup link; open it once
npm test                          # unit tests (vitest)
npm run e2e                       # build, then end-to-end tests with /usr/bin/chromium
npm run build                     # web app into dist/
npm start                         # serves dist/ and api/ws on :8791
```

A device key works only on the origin where you open the setup link. For
development, make the key with the Vite address as `PUBLIC_URL`.

Environment: `PORT` (8791), `HOST` (127.0.0.1), `DATA_DIR` (./data), `BASE_PATH`
(for example `/write`; requests with and without the prefix both work),
`PUBLIC_URL` (used only by `npm run key` for the printed link).

## Import Saber notes

```sh
DATA_DIR=./data npm run import-saber -- ~/Documents/Saber [--replace]
```

Stop the server first, because it reads the notes only when it starts. The
subfolders become folders. A second run skips notes that were imported before.
With `--replace`, it imports a note again if its Saber file changed, and drops
any changes made to that note in just-write.

Not converted: typed text, PDF page backgrounds (kept in `saber-backgrounds.json`),
image cropping. Dotted lines become solid. Images are placed on their pages.

Notes imported before images were placed get them with (server stopped; a second run
adds nothing):

```sh
DATA_DIR=./data npm run import-saber -- --apply-images
```

## Deploy

DEPLOY.md has the systemd unit and the update steps.

## Data

- `data/keys.json`: device names and key hashes.
- `data/folders.json`: empty folders.
- `data/notes/<note>/note.json`: title, folder, page kind, background.
- `data/notes/<note>/ops/<device>.jsonl`: one change per line, append only.
- `data/notes/<note>/assets/<sha256>`: image files, named by their content.

ARCHITECTURE.md, section "Protocol", has the format. To back up the notes,
copy `DATA_DIR`.

## Not done yet

PDFs as page backgrounds, text boxes, thumbnails, dark mode, pressure.
