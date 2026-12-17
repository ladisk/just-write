// Changes to a note's meta (title, page kind, background): written to this device, then sent to
// the server as meta messages, so other devices see them live. Used by the note and by the
// note menu of the notes list.

import type { BgKind, NoteMeta, PageKind } from '../shared/ops.ts';
import * as db from './db.ts';
import type { Sync } from './sync.ts';

export type Look = { pages?: PageKind; bg?: BgKind; bgGap?: number | null; bgW?: number | null; pageNums?: boolean };

/** Sets the page kind, background or page numbers; null removes the line spacing or width. Returns the new meta. */
export async function saveLook(sync: Sync, note: string, change: Look, fallback?: NoteMeta): Promise<NoteMeta> {
  const m = await db.getNote(note);
  const next: NoteMeta = { ...(m ?? fallback ?? { id: note, title: 'Untitled', created: Date.now(), changed: Date.now() }), ...change } as NoteMeta;
  for (const k of ['bgGap', 'bgW'] as const) if (next[k] == null) delete next[k];
  await db.putNotes([next]);
  await sync.saveMeta({ note, ...change });
  return next;
}

/** "Add date" in the Rename dialog: the note's creation date (YY-MM-DD) at the start, replacing one already there. */
export function withDate(title: string, created: number): string {
  const d = new Date(created), p = (n: number) => String(n).padStart(2, '0');
  const rest = title.replace(/^\d{2}-\d{2}-\d{2}\s*/, '').replace(/^Untitled$/, '');
  return `${p(d.getFullYear() % 100)}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${rest}`;
}
export const dateButton = (created: number) => ({ label: 'Add date', apply: (v: string) => withDate(v, created) });

export async function saveTitle(sync: Sync, note: string, title: string) {
  const m = await db.getNote(note);
  if (m) await db.putNotes([{ ...m, title }]);
  await sync.saveMeta({ note, title });
}
