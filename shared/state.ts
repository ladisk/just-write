// The note-state reducer: the current note is what we get by applying all ops.
//
// Ops from different devices may arrive in any order and more than once, so
// the result must not depend on order: a stroke is visible when it was added
// and its del count minus undel count is not positive. Counting commutes.

import { parseId, type Have, type Op, type Stroke } from './ops.ts';

export interface StrokeEntry {
  id: string;
  stroke: Stroke;
  /** Order of arrival; used as drawing order. */
  seq: number;
}

/** A stroke whose visibility changed through an op. */
export interface Change {
  id: string;
  visible: boolean;
}

export class NoteState {
  private applied = new Set<string>();
  private strokes = new Map<string, StrokeEntry>();
  private dels = new Map<string, number>();
  private haveMap: Have = {};
  private seq = 0;

  /** Applies one op; returns the strokes whose visibility changed. Re-applying an op does nothing. */
  apply(op: Op): Change[] {
    if (this.applied.has(op.id)) return [];
    this.applied.add(op.id);
    const pid = parseId(op.id);
    if (pid && (this.haveMap[pid.device] ?? 0) < pid.n) this.haveMap[pid.device] = pid.n;
    if (op.t === 'add') {
      if (this.strokes.has(op.id)) return [];
      this.strokes.set(op.id, { id: op.id, stroke: op.stroke, seq: this.seq++ });
      return this.isVisible(op.id) ? [{ id: op.id, visible: true }] : [];
    }
    const d = op.t === 'del' ? 1 : -1;
    const out: Change[] = [];
    for (const id of op.ids) {
      const before = this.isVisible(id);
      this.dels.set(id, (this.dels.get(id) ?? 0) + d);
      const after = this.isVisible(id);
      if (before !== after) out.push({ id, visible: after });
    }
    return out;
  }

  applyAll(ops: Iterable<Op>): Change[] {
    const out: Change[] = [];
    for (const op of ops) for (const c of this.apply(op)) out.push(c);
    return out;
  }

  has(opId: string) { return this.applied.has(opId); }
  isVisible(id: string) { return this.strokes.has(id) && (this.dels.get(id) ?? 0) <= 0; }
  get(id: string) { return this.strokes.get(id); }

  /** Visible strokes in drawing order. */
  visible(): StrokeEntry[] {
    const out: StrokeEntry[] = [];
    for (const e of this.strokes.values()) if (this.isVisible(e.id)) out.push(e);
    return out;
  }

  /** Highest op counter seen from each device, for the `have` of an `open`. */
  have(): Have { return { ...this.haveMap }; }
}
