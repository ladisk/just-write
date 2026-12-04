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
- Live sharing goes through the VPS; no device connects to the laptop.
- Optional later: a native iPad helper that casts the screen over USB, for
  rooms without internet.

## Pages and content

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
  Two-finger tap undo, three-finger tap redo. Fingers never draw, unless "Draw with
  finger" is on (per device; on by default only on a device that has never used a pen).
  Then one finger draws and two fingers pan and zoom; a stroke that becomes a pinch is dropped.
- Easy copy and paste between notes.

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

## Floating palette (done)

- Option, off by default (More > "Palette..."). A round button with the current tool; the
  tools you pick open around it in a full circle (two rings when there are many). By default:
  pen and highlighter presets, shape, lasso, eraser. Optional, off until ticked in "Tools in
  the palette" (More > Palette, or Settings > Palette): laser, line, arrow, rectangle, circle,
  undo, redo, insert image, pin area, paste, follow, draw with finger, add page, colour. Each
  does what its toolbar or menu twin does; actions leave the current tool alone, toggles show
  on or off. Colour opens swatches, recent colours and the full sliders, and sets the colour of
  the current pen, or of the selection. Saved palettes keep their items. It stays open after a pick unless "Keep open" is switched off. The top bar
  keeps all tools. Drag the button to move it; the place is kept per device and per
  screen orientation.
- Where (More > Palette > Where), per device: "Fixed" or "Hold a finger" (default Fixed). Old
  "follow my hand" settings are ignored.
  - Fixed: the round button stays where you drag it; a tap opens the ring.
  - Hold a finger: no button. One finger held still on the page (450 ms, under 10 px) opens the
    ring centred on the finger, kept inside the screen below the toolbar, with the current tool in
    the middle. The held finger does not scroll, draw, undo or count as a tap. Moving before 450 ms
    is a normal scroll (or a stroke with finger drawing); a second finger before 450 ms cancels the
    hold; with finger drawing on, the dot of the held finger is dropped, never saved. A pen or
    mouse press never opens it; on a laptop a right-click on the page opens it at the cursor.
  - Pick by tap (Pencil, mouse, finger), or hold, slide and lift: the finger that opened the ring
    slides toward a tool and lifts. From 30 px off the centre the item in that direction (nearest
    angle, on the nearest ring) is lit and picked on lift, without hitting it exactly. Lifting
    near the centre picks nothing and leaves the ring open. Items keep fixed places.
  - A pick closes the ring unless "Keep open after picking" is on; then it closes on a tap on
    the hub, a tap on the page outside it, or a stroke starting outside it.
  - The first time it is chosen, a one-line tip: "Hold a finger on the page to open the
    palette". The Help page has a line.
- Taps on the palette never draw.

## Later

- Android, handwriting search, typed text boxes, ruler, partial eraser, pressure.
