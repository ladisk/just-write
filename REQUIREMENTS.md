# just-write: requirements

Handwritten notes for lectures and meetings. Agreed 2026-12-04.

## Platforms

- Web app, one codebase. iPad (Safari, installed to the home screen), laptop
  (Linux, Chrome/Chromium; later a desktop wrapper), Windows and Mac. Android later.
- On a narrow screen (a phone) every toolbar action stays reachable: buttons that do not
  fit move to the More menu; More, Follow and a "Draw with finger" switch are always shown.
- Writing works offline. Notes are kept on the device and sync when online.

## Lectures

- Write on the iPad or on the laptop.
- The laptop/projector shows exactly the iPad's view (page, scroll, zoom),
  drawn from the strokes, not from video. Tested: feels live.
- Pinned areas of the iPad show on the projector too, live, read-only, in the same place of
  the view and with the same content. Nothing is sent while there are no pins.
- Live sharing goes through the VPS; no device connects to the laptop.
- Optional later: a native iPad helper that casts the screen over USB, for
  rooms without internet.

## Pages and content

- Page numbers (More > Page style, per note, off by default): at the bottom centre of A4 pages, on screen and in the PDF.
  Settings > Defaults > "Page numbers in new notes" (per device) makes new notes start with them; other notes stay as they are.
- Blank, lined and grid pages. Per note: fixed A4 pages scrolling down, or an
  infinite canvas.
- PDFs (annotate slides, papers) and images must work well, for meeting notes.
  They need not be tuned for live casting.

## Ink and tools (first version)

- Pen, highlighter, whole-stroke eraser, lasso (select, move, delete,
  recolour), shapes (line, arrow, rectangle, circle), laser pointer (fades).
- Constant line width.
- Pen draws, one finger scrolls (with momentum), two fingers pan and zoom. A clearly
  vertical (or sideways) scroll keeps that direction; a diagonal one is free.
  Two-finger tap undo, three-finger tap redo (by default; see Gestures). Fingers never draw, unless "Draw with
  finger" is on (per device; on by default only on a device that has never used a pen).
  Then one finger draws and two fingers pan and zoom; a stroke that becomes a pinch is dropped.
- A double tap with one finger (a double click with the mouse) brings the floating palette to
  that point and opens it, when the palette is on; with it off, nothing happens. It never draws,
  scrolls or undoes. A pen double tap does nothing special (two dots), and with "Draw with
  finger" on a finger double tap is two dots, so it does not move the palette. Fit width is a
  button in the More menu (View): it fits the page width, and a second press goes back to the view
  before (only while the view has not moved since).
- Easy copy and paste between notes.
- Defaults for every note (Settings > Defaults, per device): "Open at fit width", "Lock zoom",
  "Scroll up and down only". A note uses the default until its own switch in More > View is used;
  from then it keeps its own value. "Open at fit width" applies each time a note opens.
- Gestures (Settings > Gestures, per device): one-finger double tap, two-finger tap, three-finger
  tap, pen side button, swipe left, swipe right. Each runs one action: Nothing, Undo, Redo,
  Pen/eraser switch, Last tool, Eraser, Lasso, Laser, Arrow, Shape, Palette here (not for swipes),
  Fit width, Follow on/off. Defaults: palette, undo, redo, nothing. A short label names the action.
- The pen side button (laptop pens) with an action runs it once and does not draw while held; with
  Nothing it erases while held. Apple Pencil double tap and squeeze do not reach web pages.
- A swipe is one finger sideways at least 80 px, only while "Scroll up and down only" is in effect;
  the view does not move. A slanted vertical scroll never swipes. Picking a swipe action turns the
  default "Scroll up and down only" on.
- One-shot tools (Settings > Tools): after one shape, and after one eraser stroke that erased
  something, back to the pen in use before, or stay (default).
- Logo (Settings > Logo, per device, off by default): a picked PNG or SVG, 40 px high, in the bottom right
  corner of the window while a note is open, on A4 and infinite pages. It stays there while the page moves, takes no
  pointer input, and is not in the note or the PDF export.
- Laser trail (Settings > Tools, per device): 1 s (default), 2 s, 3 s or 5 s before it fades; the
  trail is sent with its length, so the screens that follow show it as long.
- Look (Settings > Look, per device): Colours Warm paper (default), Calm, Dark or Auto; Bar Full width (default) or
  Floating (Back and the tools as two rounded panels over the page; always full width on a phone).
  Applied at once, set as body classes before the first paint. All colours are CSS variables on
  `body.look-warm` / `body.look-calm` / `body.look-dark` (and PAPER in look.ts for the ink canvas).
  PDF export stays white paper with the real colours.
- Dark: very dark desk, dark grey page, dark bar and menus, light text, `theme-color` and
  `color-scheme` follow. Auto follows the device (`prefers-color-scheme`), live: Warm by day,
  Dark by night. Ink keeps its stored colour (sync, other devices, PDF, copy); only the screen
  maps it: black and near-black show near-white, other dark colours get just enough lightness
  (same hue) to read, bright colours and images stay. Pen buttons, palette and colour swatches
  show the mapped colour; picking stores the real one. The mapping is cached per colour string
  and read once at stroke start; no extra layer over the ink. Nothing goes over the wire.

- Keyboard shortcuts on a laptop, in a note only, never in a text box or while a dialog is open:
  undo, redo, copy, cut, paste, select all, Esc, pen 1 to 9, E, L, S, P, H, F, 0, zoom. They are
  listed in Help and in the button titles, and cost no startup size.

## Notes and storage

- Folders of notes.
- Reliable central sync to the VPS (own server). Notes stay plain, documented files.
- Import all Saber notes, keeping the folder structure.
- Export a note as PDF (important).
- The notes list reaches the per-device settings (pens, "Draw with finger", palette, dimming,
  help, version) and the actions of a note (rename, move, delete, page kind, background, PDF
  export) without opening the note. The PDF from the list is never stale: it fetches the
  note's latest changes first.

## Speed

- As close to real time as possible, on the device and on the shared screen.
- Architecture must stay fast with full notes and allow extensions later.
- The app stays lightweight, always. Every new feature is checked for its effect on
  the time to open the app and a note, on writing latency, on the size of the
  startup bundle, and on what live sharing sends. Heavy parts load only when first
  used. A feature that makes these noticeably worse is left out or changed.

## Obvious controls

- It must be obvious what every control does. Each icon button shows its name on a long
  press, and each new control gets a line on the Help page. Prefer a short word to an
  unclear symbol.

## Palette (done)

Two styles, chosen in More > Settings > Palette > Style (kept per device): Floating (default) and Side bar.

- Option, off by default (More > Settings > Palette). A round button with the current tool; the
  tools you pick open around it in a full circle (two rings when there are many). By default:
  pen and highlighter presets, shape, lasso, eraser. Optional, off until ticked in "Tools in
  the palette" (More > Settings > Palette, or Settings > Palette in the list): laser, line, arrow, rectangle, circle,
  undo, redo, insert image, pin area, paste, follow, draw with finger, add page, colour. Each
  does what its toolbar or menu twin does; actions leave the current tool alone, toggles show
  on or off. Colour opens swatches, recent colours and the full sliders, and sets the colour of
  the current pen, or of the selection. Saved palettes keep their items. It stays open after a pick unless "Keep open" is switched off. The top bar
  keeps all tools. Drag the button to move it; the place is kept per device and per
  screen orientation.
- Place: the round button stays where you drag it, or where you double tap the page (a double
  click with the mouse; not a pen, and not with "Draw with finger" on). The ring opens centred
  on the tap, kept inside the screen below the toolbar, with no glide; the place is saved like a
  drag. With the palette off a double tap does nothing. The palette menu says "Double tap the
  page to bring it there." Old "Where" and "Hold a finger" settings are ignored.
- A pick closes the ring unless "Keep open after picking" is on. A ring opened by a double tap
  closes on a tap on the hub, a tap on the page outside it, or a stroke starting outside it.
- Taps on the palette never draw.
- Side bar (style "Side bar"): one column of the same items ("Tools in the palette", same actions) on the
  screen edge away from the writing hand, for the free thumb: one tap picks, nothing to open. Side:
  Left (default, for right-handed writers) or Right. A solid panel of 44 px buttons (40 px under 600 px
  width), below the toolbar and inside the screen; it scrolls when the items do not fit. The current
  tool is highlighted and toggles show on or off. Drag the grip at its top, or drag anywhere on the
  bar that is not a tap, to move it up or down; the place is kept per device and per orientation. A
  tab at its bottom collapses it to a thin handle on the edge, a tap on the handle brings it back
  (kept per device). Colour opens its chooser beside the bar. Finger and Pencil taps both work and
  never draw. The double tap does nothing in this style and the floating button is not shown. The code
  is its own lazy chunk, loaded only while the palette is on in this style.

## Devices, users and sharing (done)

- Admin page, reachable only inside the Tailscale network: its own listener on 127.0.0.1
  (ADMIN_PORT), exposed with `tailscale serve`. Devices (name, user, last seen, created; rename,
  revoke at once), pairing codes, users and shares. It shows the Tailscale login when known.
- Pairing instead of setup links: a one-time code (XXXX-XXXX, 8 symbols without look-alikes, valid
  10 minutes) with a QR code of the app URL. The app without a key shows "Pair this device" (code and
  a device name from the browser); `#pair=` in the URL fills in the code. At most 10 attempts per IP
  per 10 minutes, and failures slow everyone down. Setup links keep working.
- Optional users: one user stays the default with no visible change. Every device belongs to one
  user; a user sees only their own notes and those shared with them. Existing data belongs to the
  first user. Settings shows "Signed in as …" when there is more than one user.
- Sharing a note or a folder (and everything below it, also later notes) with another user, Read or
  Write, from the notes list. Shared notes are in "Shared with me", grouped by owner. Read-only notes
  open read-only with a "Read only" chip. The server checks every access. Follow works between the
  devices of one user, on any note the user may read. A screen that joins a note follows the
  presenter's view and pins at once, without waiting for the presenter to move.
- None of this costs a single user anything: the pairing screen and the sharing dialogs are lazy chunks.

## Later

- Android, handwriting search, typed text boxes, ruler, partial eraser, pressure.
