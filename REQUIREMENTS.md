# just-write: requirements

Handwritten notes for lectures and meetings. Agreed 2026-12-04.

## Platforms

- Web app, one codebase. iPad (Safari, installed to the home screen), laptop
  (Linux, Chrome/Chromium; later a desktop wrapper), Windows and Mac. Android later.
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
- Pen draws, one finger scrolls (with momentum), two fingers pan and zoom.
  Two-finger tap undo, three-finger tap redo. Fingers never draw.
- Easy copy and paste between notes.

## Notes and storage

- Folders of notes.
- Reliable central sync to the VPS (own server). Notes stay plain, documented files.
- Import all Saber notes, keeping the folder structure.
- Export a note as PDF (important).

## Speed

- As close to real time as possible, on the device and on the shared screen.
- Architecture must stay fast with full notes and allow extensions later.
- The app stays lightweight, always. Every new feature is checked for its effect on
  the time to open the app and a note, on writing latency, on the size of the
  startup bundle, and on what live sharing sends. Heavy parts load only when first
  used. A feature that makes these noticeably worse is left out or changed.

## Later

- Android, handwriting search, typed text boxes, ruler, partial eraser, pressure.
- Floating palette (option, off by default): a round button with the current tool; the
  tools you pick (pens, shapes, lasso, eraser) open around it in a half or full circle
  and can stay open. The top bar keeps all tools. A switch makes it follow the hand:
  it stays put while you write within a circle around it and glides to the hand only
  when a stroke ends outside that circle. Mock-up: mockups/palette-options.html.
