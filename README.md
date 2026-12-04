# just-write

Handwritten notes in the browser: fast ink on the iPad, live on the laptop.
See REQUIREMENTS.md.

`spike/` is the first test: an ink page (`index.html`) and a relay
(`relay.py`, run with `uv run --script relay.py`) that passes strokes and the
view between screens in the same room (`?room=name`).
