// "Export PDF", for the note and for the notes list: asks about the background, builds the PDF
// (pdf.ts, with pdf-lib) and delivers it. Loaded on first use.

import type { NoteMeta } from '../shared/ops.ts';
import type { NoteState } from '../shared/state.ts';
import * as assets from './assets.ts';
import { actionBox, alertBox, optionBox } from './ui.ts';

let exporting = false;

/** An image file for the PDF: JPEG and PNG as they are, other kinds as PNG; waits at most 15 s for a file. */
async function pdfImage(note: string, asset: string) {
  const until = Date.now() + 15_000;
  const row = await assets.fetchAsset(note, asset, () => Date.now() < until);
  if (!row) return null;
  if (row.type === 'image/jpeg' || row.type === 'image/png') return { bytes: new Uint8Array(row.bytes), type: row.type as 'image/jpeg' | 'image/png' };
  if (!row.type.startsWith('image/')) return null;
  return { bytes: await (await import('./image.ts')).toPng(row.bytes, row.type), type: 'image/png' as const };
}

/** `state` is read after the background question, so the list can fetch the latest ops first. */
export async function exportNote(o: { id: string; title: string; meta: NoteMeta | undefined; state: () => NoteState | Promise<NoteState> }) {
  if (exporting) return;
  const background = (o.meta?.bg ?? 'blank') === 'blank' ? true : await optionBox('Export PDF', 'With background', true, 'Export');
  if (background === null) return;
  exporting = true;
  try {
    const pdf = await import('./pdf.ts');   // pdf-lib only when needed
    const bytes = await pdf.buildPdf(await o.state(), o.meta, { background, image: a => pdfImage(o.id, a) });
    await pdf.deliverPdf(bytes, pdf.pdfName(o.title),
      share => actionBox('The PDF is ready.', 'Share', () => { share(); }));
  } catch (e) {
    console.warn('PDF export:', e);
    alertBox('The PDF could not be made.');
  } finally { exporting = false; }
}
