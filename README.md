# just-write

Handwritten notes in the browser: fast ink on the iPad, live on the laptop.
See REQUIREMENTS.md.

`spike/` is the first test: an ink page (`index.html`) and a relay
(`relay.py`, run with `uv run --script relay.py`) that passes strokes and the
view between screens in the same room (`?room=name`).

## Run

Needs Node 22.18 or newer (the server runs the TypeScript files directly).

```sh
npm install
npm run dev                       # server on :8791 plus Vite on :5173 with hot reload
PUBLIC_URL=http://localhost:5173/ npm run key -- laptop   # prints a setup link; open it once
npm test                          # unit tests (vitest)
npm run e2e                       # build, then end-to-end tests with /usr/bin/chromium
npm run build                     # web app into dist/
npm start                         # serves dist/ and api/ws on :8791
npm run key -- ipad               # new device key; prints PUBLIC_URL/#key=...
```

Environment: `PORT` (8791), `HOST` (127.0.0.1), `DATA_DIR` (./data), `BASE_PATH`
(for example `/write`; requests with and without the prefix both work),
`PUBLIC_URL` (used only by `npm run key` for the printed link).

A device key works only on the origin where the setup link is opened, so make the
dev key with the Vite address as `PUBLIC_URL`.

Data: `data/keys.json` (device names and key hashes), `data/folders.json` (folders),
`data/notes/<note>/note.json`
and `data/notes/<note>/ops/<device>.jsonl` (one op per line, append only). The op
format is in ARCHITECTURE.md, "Protocol".
