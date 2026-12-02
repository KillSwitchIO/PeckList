// Pasting attaches (Ben, 2026-12-01: "I want image paste support added to the app"): what a paste
// on a task's details hands to useAttachFiles, the same way as the picker and a drop.
import { t } from '../i18n/i18n.ts';

/** The extension a pasted picture's type says ("image/jpeg" is .jpg). */
function extensionOf(type: string, name: string): string {
  const sub = type.startsWith('image/') ? type.slice('image/'.length) : '';
  const known: Record<string, string> = { jpeg: 'jpg', 'svg+xml': 'svg', 'x-icon': 'ico' };
  if (sub) return Object.hasOwn(known, sub) ? known[sub]! : sub.replace(/[^a-z0-9]/gi, '');
  return /\.([a-z0-9]+)$/i.exec(name)?.[1] ?? 'png';
}

/** A picture straight from the clipboard has no name of its own ("image.png" in every browser). */
const unnamed = (file: File) =>
  file.type.startsWith('image/') &&
  (file.name === '' || /^(image|blob)(\.[a-z0-9]+)?$/i.test(file.name));

const two = (n: number) => String(n).padStart(2, '0');

/** "2026-12-01 143005": the local time a pasted picture or a photo is named by. */
export function fileStamp(now: Date): string {
  return (
    `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ` +
    `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  );
}

/**
 * A pasted file as it is attached: a picture with no name of its own becomes "Pasted image
 * 2026-12-01 143005.png" (local time, the extension from its type); a file with a name keeps it.
 */
export function namePasted(file: File, now: Date): File {
  if (!unnamed(file)) return file;
  const when = fileStamp(now);
  const name = `${t('files.pastedImage', { when })}.${extensionOf(file.type, file.name)}`;
  return new File([file], name, { type: file.type, lastModified: file.lastModified });
}

/** Whether a paste lands in a text box: a field, or the notes editor. */
export function inTextField(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])') !== null
  );
}

/**
 * The files a paste attaches, named (namePasted). In a text box the text wins: with any plain
 * text on the clipboard nothing attaches and the text goes in as always. Elsewhere, and in a text
 * box when the clipboard holds only files (a snipped screenshot, a browser's "Copy image"), the
 * files attach.
 */
export function filesToAttach(data: DataTransfer | null, textField: boolean, now: Date): File[] {
  if (!data) return [];
  let files = Array.from(data.files ?? []);
  // Some browsers list a pasted picture only among the items.
  if (files.length === 0) {
    files = Array.from(data.items ?? [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
  }
  if (files.length === 0) return [];
  if (textField && Array.from(data.types ?? []).includes('text/plain')) return [];
  return files.map((file) => namePasted(file, now));
}
