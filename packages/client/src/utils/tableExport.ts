import type { ChatTableData } from '../components/chatRenderers';

/**
 * A signed cell that is only a value: dashes, or one number with a unit or a note,
 * such as `-5%`, `+1,500`, `-1.5e-3`, `-3 days` or `-1,500円（税込）`. It lists the
 * characters a unit and a note may have, so that no reference or operator gets by. A
 * unit in front of a note has no Latin letters, which would make it a function call.
 */
const SIGNED_VALUE = new RegExp(
  '^[+\\-＋－](?:[+\\-＋－]*'
  + '|\\s*[¥￥$€£]?[\\d０-９.][\\d０-９.,]*(?:e[+\\-]?\\d+)?'
  + '(?:[\\p{L}\\s%％°]*|[\\p{Lo}\\s%％°]*[(（][\\p{L}\\p{N}\\s%％°.,、。・/\\-]*[)）]))$',
  'iu',
);

/** A cell that starts with `@` and is only a name, such as `@name` or `@scope/pkg`. */
const AT_NAME = /^[@＠][\p{L}\p{N}\s_./-]*$/u;

/**
 * Whether a spreadsheet would run the cell as a formula: anything after `=`, anything
 * but a name after `@`, and anything but a value after `+` or `-`.
 * The last one also covers `+81-90-0000-0000`, which becomes a negative number, and
 * `- none`, which becomes an error. The full-width forms count too, since a Japanese
 * Excel reads them the same way.
 */
function isFormula(cell: string): boolean {
  return /^[=＝]/.test(cell)
    || (/^[@＠]/.test(cell) && !AT_NAME.test(cell))
    || (/^[+\-＋－]/.test(cell) && !SIGNED_VALUE.test(cell));
}

/**
 * Keeps a cell from running as a formula by marking it as text with a leading `'`.
 * The answer can repeat text from an untrusted source, and a formula can send the
 * rest of the sheet to a URL, the same leak that rendering images as links prevents.
 */
function asText(cell: string): string {
  return isFormula(cell) ? `'${cell}` : cell;
}

function lines({ headers, rows }: ChatTableData, toLine: (cells: string[]) => string, newline: string): string {
  return [headers, ...rows].map(toLine).join(newline);
}

function quoted(text: string): string {
  return `"${text.replace(/"/g, '""')}"`;
}

function tsvCell(cell: string): string {
  const text = asText(cell.replace(/\s+/g, ' '));
  // A spreadsheet reads a quote only at the start of a cell as quoting. Unquoted, it
  // would swallow the cells after it, or hide a formula from `asText`.
  return text.startsWith('"') ? quoted(text) : text;
}

/** Tab-separated text, which pastes into a spreadsheet as cells. */
export function tableToTsv(table: ChatTableData): string {
  return lines(table, (cells) => cells.map(tsvCell).join('\t'), '\n');
}

function csvCell(cell: string): string {
  // `;` as well, since it separates cells where the decimal separator is a comma.
  const text = asText(cell);
  return /[",;\r\n]/.test(text) ? quoted(text) : text;
}

/** RFC 4180 CSV with a byte order mark, without which Excel misreads non-ASCII text. */
export function tableToCsv(table: ChatTableData): string {
  return `\uFEFF${lines(table, (cells) => cells.map(csvCell).join(','), '\r\n')}\r\n`;
}

/** How long a saved blob stays readable. A browser can start reading it well after the click. */
const REVOKE_AFTER_MS = 40_000;

/** Saves a blob as a file, as a click on a download link would. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}
