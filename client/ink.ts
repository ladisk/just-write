// Ink view, ported from spike/index.html. Pen draws, one finger scrolls (with momentum), two
// fingers pan and zoom, two-finger tap = undo, three-finger tap = redo. A mouse draws too; the
// wheel scrolls, Ctrl + wheel zooms. Fingers never draw.
//
// Speed: the live stroke is drawn straight onto the screen canvas in the pointer event (only the
// new segments), and finished content is kept as cached 512 px tiles, so a scroll only copies
// bitmaps. Strokes are found through a grid index, so tiles of full notes render fast.

import {
  HL_ALPHA, HL_WIDTH, PAGE_H, PAGE_W, PEN_WIDTH, docHeight, pageOf, pageTop, round2, roundPts,
  type LiveMsg, type Stroke, type Tool,
} from '../shared/ops.ts';
import type { Change, NoteState } from '../shared/state.ts';

const BG = '#8a8f98', TILE = 512, MAX_TILES = 160, CELL = 128;

export type ToolKind = Tool | 'eraser';

export interface InkHost {
  tool(): { kind: ToolKind; color: string };
  /** Op id for a new stroke, or null if this device cannot write yet. */
  newId(): string | null;
  commit(id: string, stroke: Stroke): void;
  erase(ids: string[]): void;
  live(m: LiveMsg): void;
  undo(): void;
  redo(): void;
  /** Height of the toolbar over the top of the canvas, in CSS px. */
  topInset: number;
}

interface RStroke {
  id: string; seq: number; tool: Tool; color: string; w: number;
  path: Path2D; pts: number[]; x0: number; y0: number; x1: number; y1: number;
}

interface Remote { p: number[]; tool: Tool; color: string; w: number; ended: number }

function makePath(p: ArrayLike<number>) {
  const path = new Path2D();
  path.moveTo(p[0], p[1]);
  if (p.length === 2) path.lineTo(p[0] + 0.01, p[1]);
  for (let i = 2; i < p.length; i += 2) path.lineTo(p[i], p[i + 1]);
  return path;
}

export function createInk(host: InkHost, state: NoteState) {
  const c = document.createElement('canvas'), ov = document.createElement('canvas');
  c.className = 'ink'; ov.className = 'ink ink-ov';
  // The blending overlay is shown only while a highlighter stroke is drawn: a full-screen
  // blended layer over the ink canvas slows every frame and costs Chromium the low-latency path.
  ov.style.display = 'none';
  document.body.prepend(c, ov);
  const ctx = c.getContext('2d', { alpha: false, desynchronized: true })!;
  const octx = ov.getContext('2d', { desynchronized: true })!;

  let dpr = 1, W = 0, H = 0;   // CSS px
  let s = 1, ox = 0, oy = 0;   // view: screen = doc * s + o (CSS px)
  let base = 1;                // scale the cached tiles are drawn at
  let tiles = new Map<string, HTMLCanvasElement>();   // "ix,iy" -> canvas, oldest first
  const pool: HTMLCanvasElement[] = [];
  let pages = 1;
  let viewDirty = false, follow: { x0: number; y0: number; w: number; h: number } | null = null;
  let destroyed = false;

  // ---------- strokes and grid index ----------
  const strokes = new Map<string, RStroke>();
  const grid = new Map<string, Set<RStroke>>();
  const hidden = new Set<string>();   // erased locally, del op not yet made
  let maxY = -Infinity;

  function cells(b: { x0: number; y0: number; x1: number; y1: number }, fn: (key: string) => void) {
    for (let gx = Math.floor(b.x0 / CELL); gx <= Math.floor(b.x1 / CELL); gx++)
      for (let gy = Math.floor(b.y0 / CELL); gy <= Math.floor(b.y1 / CELL); gy++) fn(gx + ',' + gy);
  }
  function query(b: { x0: number; y0: number; x1: number; y1: number }): RStroke[] {
    const found = new Set<RStroke>();
    cells(b, k => { const set = grid.get(k); if (set) for (const st of set) found.add(st); });
    const out: RStroke[] = [];
    for (const st of found) if (st.x0 < b.x1 && st.x1 > b.x0 && st.y0 < b.y1 && st.y1 > b.y0 && !hidden.has(st.id)) out.push(st);
    return out.sort((a, b) => a.seq - b.seq);
  }
  function addStroke(id: string) {
    const e = state.get(id); if (!e || strokes.has(id)) return null;
    const p = e.stroke.p, h = e.stroke.w / 2;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
    }
    const st: RStroke = { id, seq: e.seq, tool: e.stroke.tool, color: e.stroke.color, w: e.stroke.w,
      path: makePath(p), pts: p, x0: x0 - h, y0: y0 - h, x1: x1 + h, y1: y1 + h };
    strokes.set(id, st);
    cells(st, k => { let set = grid.get(k); if (!set) grid.set(k, set = new Set()); set.add(st); });
    maxY = Math.max(maxY, y1);
    return st;
  }
  function removeStroke(id: string) {
    const st = strokes.get(id); if (!st) return null;
    strokes.delete(id);
    cells(st, k => grid.get(k)?.delete(st));
    if (st.y1 - st.w / 2 >= maxY) { maxY = -Infinity; for (const o of strokes.values()) maxY = Math.max(maxY, o.y1 - o.w / 2); }
    return st;
  }
  // Always one empty page after the last page with ink.
  function updatePages() {
    const n = maxY === -Infinity ? 1 : pageOf(maxY) + 2;
    if (n !== pages) { pages = n; setBase(s); clampView(); request(true); }
  }

  // ---------- view ----------
  function snap() { ox = Math.round(ox * dpr) / dpr; oy = Math.round(oy * dpr) / dpr; }
  function clampView() {
    const dw = PAGE_W * s, dh = docHeight(pages) * s;
    ox = dw < W ? Math.min(Math.max(ox, -dw / 2), W - dw / 2) : Math.min(Math.max(ox, W - dw - 100), 100);
    oy = Math.min(Math.max(oy, H - dh - 200), 200);
  }
  let initial = true;
  function resize() {
    dpr = window.devicePixelRatio || 1;
    W = document.documentElement.clientWidth; H = window.visualViewport ? Math.round(window.visualViewport.height) : innerHeight;
    for (const cv of [c, ov]) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      cv.style.width = W + 'px'; cv.style.height = H + 'px';   // exact visible area, not 100vh
    }
    // a rotation changes what this screen shows, so followers get it; opening a note does not
    if (initial) { s = Math.min((W - 32) / PAGE_W, 3); ox = (W - PAGE_W * s) / 2; oy = host.topInset; initial = false; }
    else viewDirty = true;
    snap(); setBase(s); request(true);
  }
  function setBase(v: number) { base = v; for (const t of tiles.values()) pool.push(t); tiles = new Map(); }
  const toDoc = (x: number, y: number): [number, number] => [(x - ox) / s, (y - oy) / s];
  function localView() { follow = null; viewDirty = true; }

  // ---------- tiles ----------
  function styleInk(g: CanvasRenderingContext2D, tool: Tool, color: string, w: number) {
    g.lineWidth = w; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = color;
    g.globalAlpha = tool === 'hl' ? HL_ALPHA : 1;
  }
  function renderTile(ix: number, iy: number, into?: HTMLCanvasElement) {
    const t = into || pool.pop() || document.createElement('canvas');
    t.width = TILE; t.height = TILE;
    const g = t.getContext('2d', { alpha: false })!;
    const k = base * dpr, tx = ix * TILE / k, ty = iy * TILE / k, tw = TILE / k;
    g.setTransform(k, 0, 0, k, -ix * TILE, -iy * TILE);
    g.globalAlpha = 1;
    g.fillStyle = BG; g.fillRect(tx, ty, tw, tw);
    g.fillStyle = '#fff';
    for (let i = 0; i < pages; i++) {
      const top = pageTop(i);
      if (top < ty + tw && top + PAGE_H > ty && tx < PAGE_W && tx + tw > 0) g.fillRect(0, top, PAGE_W, PAGE_H);
    }
    // highlighter beneath pen strokes
    const list = query({ x0: tx, y0: ty, x1: tx + tw, y1: ty + tw });
    for (const pass of ['hl', 'pen'] as const)
      for (const st of list) if (st.tool === pass) { styleInk(g, st.tool, st.color, st.w); g.stroke(st.path); }
    return t;
  }
  // Redraw the cached tiles under a doc rectangle in place.
  function refresh(b: { x0: number; y0: number; x1: number; y1: number }) {
    const k = base * dpr;
    for (let ix = Math.floor(b.x0 * k / TILE); ix <= Math.floor(b.x1 * k / TILE); ix++)
      for (let iy = Math.floor(b.y0 * k / TILE); iy <= Math.floor(b.y1 * k / TILE); iy++) {
        const t = tiles.get(ix + ',' + iy);
        if (t) renderTile(ix, iy, t);
      }
  }

  // ---------- frame ----------
  let queued = false, forceNext = false, clearOverlay = false, frameMax = 0;
  function request(force?: boolean) { if (force) forceNext = true; if (!queued && !destroyed) { queued = true; requestAnimationFrame(frame); } }
  function frame(now: number) {
    queued = false;
    if (destroyed) return;
    const t0 = performance.now(), force = forceNext; forceNext = false;
    const moving = stepMomentum(now);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
    ctx.fillStyle = BG; ctx.fillRect(0, 0, c.width, c.height);
    const kb = base * dpr, k = s / base;
    const vx0 = -ox / s, vy0 = -oy / s, vx1 = (W - ox) / s, vy1 = (H - oy) / s;
    let missing = false;
    for (let iy = Math.floor(vy0 * kb / TILE); iy <= Math.floor(vy1 * kb / TILE); iy++)
      for (let ix = Math.floor(vx0 * kb / TILE); ix <= Math.floor(vx1 * kb / TILE); ix++) {
        const key = ix + ',' + iy;
        let t = tiles.get(key);
        if (t) tiles.delete(key);
        else if (force || performance.now() - t0 < 6) t = renderTile(ix, iy);
        else { missing = true; continue; }
        tiles.set(key, t);
        const dx = ox * dpr + ix * TILE * k, dy = oy * dpr + iy * TILE * k, size = TILE * k;
        if (k === 1) ctx.drawImage(t, Math.round(dx), Math.round(dy));
        else ctx.drawImage(t, dx, dy, size, size);
      }
    while (tiles.size > MAX_TILES) { const [key, t] = tiles.entries().next().value!; tiles.delete(key); pool.push(t); }
    if (follow) letterbox(follow);
    for (const r of remote.values()) if (r.tool === 'hl') drawPts(ctx, r, 0);
    for (const r of remote.values()) if (r.tool === 'pen') drawPts(ctx, r, 0);
    if (cur) drawLive(0);
    else if (clearOverlay) { clearOverlay = false; octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, ov.width, ov.height); ov.style.display = 'none'; }
    if (viewDirty) { viewDirty = false; sendView(); }
    frameMax = Math.max(frameMax, performance.now() - t0);
    if (missing || moving) request();
  }
  // Dims what lies outside the followed screen's view.
  function letterbox(v: { x0: number; y0: number; w: number; h: number }) {
    const x = (v.x0 * s + ox) * dpr, y = (v.y0 * s + oy) * dpr, w = v.w * s * dpr, h = v.h * s * dpr;
    ctx.fillStyle = 'rgba(40,44,52,0.55)';
    ctx.fillRect(0, 0, c.width, Math.max(0, y));
    ctx.fillRect(0, y + h, c.width, c.height - y - h);
    ctx.fillRect(0, y, Math.max(0, x), h);
    ctx.fillRect(x + w, y, c.width - x - w, h);
  }

  // ---------- pen ----------
  let penId: number | null = null, penUpAt = 0;
  let cur: number[] | null = null, curId: string | null = null, curTool: Tool = 'pen', curColor = '#111111';
  let erasing: number[] | null = null, erased: string[] = [];
  function viewTransform(g: CanvasRenderingContext2D) { g.setTransform(s * dpr, 0, 0, s * dpr, ox * dpr, oy * dpr); }
  function drawPts(g: CanvasRenderingContext2D, r: { p: number[]; tool: Tool; color: string; w: number }, from: number) {
    const p = r.p;
    viewTransform(g); styleInk(g, r.tool, r.color, r.w);
    g.beginPath();
    g.moveTo(p[from], p[from + 1]);
    if (p.length - from === 2) g.lineTo(p[from] + 0.01, p[from + 1]);
    for (let i = from + 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
    g.stroke();
  }
  // The live highlighter goes on the overlay, opaque: the overlay's CSS opacity and multiply blend
  // make it look like it lies beneath the ink, and segment joints do not darken.
  function drawLive(from: number) {
    const r = { p: cur!, tool: curTool, color: curColor, w: curTool === 'hl' ? HL_WIDTH : PEN_WIDTH };
    if (curTool === 'pen') { drawPts(ctx, r, from); return; }
    if (from === 0) { ov.style.display = ''; octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, ov.width, ov.height); }
    drawPts(octx, r, from); octx.globalAlpha = 1;
  }
  function isPen(e: PointerEvent) { return e.pointerType === 'pen' || (e.pointerType === 'mouse' && (e.buttons & 1) !== 0); }
  function coalesced(e: PointerEvent) {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    return evs.length ? evs : [e];
  }
  function penDown(e: PointerEvent) {
    const tool = host.tool();
    penId = e.pointerId; c.setPointerCapture(e.pointerId);
    momentum = null; touches.clear(); gesture = null;
    if (tool.kind === 'eraser') { erasing = toDoc(e.clientX, e.clientY); erased = []; eraseAt(erasing); return; }
    curId = host.newId();
    if (!curId) { penId = null; return; }
    curTool = tool.kind; curColor = tool.color;
    cur = toDoc(e.clientX, e.clientY);
    host.live({ t: 'b', id: curId, p: roundPts(cur), tool: curTool, color: curColor, w: curTool === 'hl' ? HL_WIDTH : PEN_WIDTH });
    drawLive(0);
  }
  function penMove(e: PointerEvent) {
    if (erasing) {
      for (const ce of coalesced(e)) { const q = toDoc(ce.clientX, ce.clientY); eraseLine(erasing, q); erasing = q; }
      return;
    }
    if (!cur) return;
    const from = cur.length - 2;
    for (const ce of coalesced(e)) { const [x, y] = toDoc(ce.clientX, ce.clientY); cur.push(x, y); }
    drawLive(from);
    host.live({ t: 'p', id: curId!, p: roundPts(cur.slice(from + 2)) });
  }
  function penUp() {
    penId = null; penUpAt = performance.now();
    if (erasing) {
      erasing = null;
      if (erased.length) host.erase(erased);
      erased = [];
      return;
    }
    if (!cur) return;
    const id = curId!, stroke: Stroke = { tool: curTool, color: curColor, w: curTool === 'hl' ? HL_WIDTH : PEN_WIDTH, p: roundPts(cur) };
    host.live({ t: 'e', id });
    if (curTool === 'hl') { clearOverlay = true; request(); }
    cur = null; curId = null;
    host.commit(id, stroke);   // comes back through apply(), which adds it to the tiles
  }

  // ---------- eraser ----------
  function distSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  function eraseAt([x, y]: number[]) {
    const r = 8 / s;
    for (const st of query({ x0: x - r, y0: y - r, x1: x + r, y1: y + r })) {
      const p = st.pts, lim = r + st.w / 2;
      let hit = p.length === 2 && Math.hypot(p[0] - x, p[1] - y) < lim;
      for (let i = 2; i < p.length && !hit; i += 2) hit = distSeg(x, y, p[i - 2], p[i - 1], p[i], p[i + 1]) < lim;
      if (hit) { hidden.add(st.id); erased.push(st.id); refresh(st); request(); }
    }
  }
  function eraseLine(a: number[], b: number[]) {
    const step = 4 / s, n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let i = 1; i <= n; i++) eraseAt([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
  }

  // ---------- fingers ----------
  const touches = new Map<number, { x: number; y: number }>();
  let gesture: { m: { x: number; y: number; d: number }; s0: number; dx: number; dy: number } | null = null;
  let tap: { max: number; t0: number; moved: boolean } | null = null;
  let samples: { t: number; x: number; y: number }[] = [];
  let momentum: { vx: number; vy: number; t: number | null } | null = null;
  function centroid() {
    let x = 0, y = 0;
    for (const p of touches.values()) { x += p.x; y += p.y; }
    const n = touches.size, pts = [...touches.values()];
    const d = n >= 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    return { x: x / n, y: y / n, d };
  }
  function anchor() {
    if (!touches.size) { gesture = null; return; }
    const m = centroid();
    gesture = { m, s0: s, dx: (m.x - ox) / s, dy: (m.y - oy) / s };
  }
  function touchMove() {
    const m = centroid(), g = gesture!;
    if (touches.size >= 2 && g.m.d > 0) s = Math.min(Math.max(g.s0 * m.d / g.m.d, 0.3), 8);
    ox = m.x - g.dx * s; oy = m.y - g.dy * s;
    clampView(); localView();
    if (s === base) snap();
    if (tap && Math.hypot(m.x - g.m.x, m.y - g.m.y) > 10) tap.moved = true;
    samples.push({ t: performance.now(), x: m.x, y: m.y });
    while (samples.length > 2 && samples[samples.length - 1].t - samples[0].t > 80) samples.shift();
    request();
  }
  function touchEnd(id: number) {
    touches.delete(id);
    if (touches.size) { anchor(); samples = []; return; }
    const now = performance.now();
    if (tap && !tap.moved && now - tap.t0 < 300) {
      if (tap.max === 2) host.undo();
      else if (tap.max === 3) host.redo();
    } else if (tap && tap.max === 1 && samples.length >= 2) {
      const a = samples[0], b = samples[samples.length - 1], dt = b.t - a.t;
      if (dt > 0 && now - b.t < 60) momentum = { vx: (b.x - a.x) / dt, vy: (b.y - a.y) / dt, t: null };
    }
    tap = null; gesture = null; samples = [];
    if (s !== base) { setBase(s); snap(); request(true); } else request();
  }
  function stepMomentum(now: number) {
    if (!momentum) return false;
    if (momentum.t === null) { momentum.t = now; return true; }
    const dt = Math.min(now - momentum.t, 50); momentum.t = now;
    const px = ox, py = oy;
    ox += momentum.vx * dt; oy += momentum.vy * dt;
    clampView(); snap(); localView();
    const f = Math.pow(0.997, dt);
    momentum.vx *= f; momentum.vy *= f;
    if (Math.hypot(momentum.vx, momentum.vy) < 0.02 || (ox === px && oy === py)) { momentum = null; return false; }
    return true;
  }

  // ---------- events ----------
  const on = <K extends keyof HTMLElementEventMap>(t: K, fn: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) =>
    c.addEventListener(t, fn as EventListener, o);
  on('pointerdown', e => {
    if (isPen(e)) { penDown(e); return; }
    if (e.pointerType !== 'touch') return;
    if (penId !== null || performance.now() - penUpAt < 300) return;   // palm while writing
    c.setPointerCapture(e.pointerId);
    momentum = null;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!tap) tap = { max: 0, t0: performance.now(), moved: false };
    tap.max = Math.max(tap.max, touches.size);
    anchor(); samples = [];
  });
  on('pointermove', e => {
    if (e.pointerId === penId) { penMove(e); return; }
    const p = touches.get(e.pointerId);
    if (!p || penId !== null) return;
    p.x = e.clientX; p.y = e.clientY;
    touchMove();
  });
  for (const type of ['pointerup', 'pointercancel'] as const)
    on(type, e => {
      if (e.pointerId === penId) { penUp(); return; }
      if (touches.has(e.pointerId)) touchEnd(e.pointerId);
    });
  let wheelTimer = 0;
  on('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey) {
      const [dx, dy] = toDoc(e.clientX, e.clientY);
      s = Math.min(Math.max(s * Math.exp(-e.deltaY * 0.01), 0.3), 8);
      ox = e.clientX - dx * s; oy = e.clientY - dy * s;
      clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => { setBase(s); snap(); request(true); }, 150);
    } else { ox -= e.deltaX; oy -= e.deltaY; }
    clampView(); if (s === base) snap();
    localView(); request();
  }, { passive: false });
  window.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('resize', resize);

  // ---------- sharing ----------
  const remote = new Map<string, Remote>();   // strokes other screens are drawing now
  let baseTimer = 0;
  function sendView() { host.live({ t: 'v', x0: round2(-ox / s), y0: round2((host.topInset - oy) / s), w: round2(W / s), h: round2((H - host.topInset) / s) }); }
  function showView(v: { x0: number; y0: number; w: number; h: number }) {
    if (penId !== null || touches.size) return;
    const top = host.topInset, ns = Math.min(W / v.w, (H - top) / v.h);
    s = ns; ox = (W - v.w * s) / 2 - v.x0 * s; oy = top + (H - top - v.h * s) / 2 - v.y0 * s;
    momentum = null; follow = v;
    if (s !== base) {
      clearTimeout(baseTimer);
      baseTimer = window.setTimeout(() => { setBase(s); snap(); request(true); }, 150);
    } else snap();
    request();
  }
  function receiveLive(m: LiveMsg) {
    const now = performance.now();
    for (const [id, r] of remote) if (r.ended && now - r.ended > 10_000) remote.delete(id);   // op never came
    switch (m.t) {
      case 'b': {
        if (state.has(m.id)) break;
        const r: Remote = { p: m.p, tool: m.tool === 'hl' ? 'hl' : 'pen', color: m.color ?? '#111111', w: m.w ?? PEN_WIDTH, ended: 0 };
        remote.set(m.id, r);
        if (r.tool === 'pen') drawPts(ctx, r, 0); else request();
        break;
      }
      case 'p': {
        const r = remote.get(m.id); if (!r) break;
        const from = r.p.length - 2; r.p.push(...m.p);
        if (r.tool === 'pen') drawPts(ctx, r, from); else request();
        break;
      }
      // kept on screen until the finished stroke arrives as an op
      case 'e': { const r = remote.get(m.id); if (r) r.ended = now; break; }
      case 'v': showView(m); break;
    }
  }

  // ---------- state changes ----------
  function apply(changes: Change[]) {
    for (const ch of changes) {
      if (ch.visible) {
        const hadRemote = remote.delete(ch.id);
        const st = addStroke(ch.id);
        if (st) { refresh(st); if (hadRemote) request(); }
      } else {
        hidden.delete(ch.id);
        const st = removeStroke(ch.id);
        if (st) refresh(st);
      }
    }
    if (changes.length) { updatePages(); request(); }
  }
  /** Shows strokes erased locally again when the erase did not become an op. */
  function unhide(ids: string[]) {
    for (const id of ids) { hidden.delete(id); const st = strokes.get(id); if (st) refresh(st); }
    request();
  }
  function destroy() {
    destroyed = true;
    window.removeEventListener('resize', resize);
    window.visualViewport?.removeEventListener('resize', resize);
    c.remove(); ov.remove();
  }

  for (const e of state.visible()) addStroke(e.id);
  pages = maxY === -Infinity ? 1 : pageOf(maxY) + 2;
  resize();

  return {
    apply, unhide, receiveLive, destroy,
    stopFollowing() { follow = null; request(); },
    /** For tests; reading resets the slowest frame time. */
    debug: () => ({ frameMax: (() => { const f = frameMax; frameMax = 0; return f; })(), strokes: strokes.size, remote: remote.size, pages, tiles: tiles.size, s, ox, oy, W, H }),
  };
}

export type Ink = ReturnType<typeof createInk>;
