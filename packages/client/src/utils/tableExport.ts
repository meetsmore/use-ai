import type { ChatTableData } from '../components/chatRenderers';

/** A cell a spreadsheet may run as a formula, by its first character. Full-width forms count too. */
const FORMULA_START = /^\s*[=@+\-＝＠＋－]/;

/** Exempt from `FORMULA_START`: a cell that is nothing but a signed number, so it still adds up, or a lone `-`. */
const SIGNED_NUMBER = /^[+\-＋－][¥￥$€£]?\.?[\d０-９][\d０-９.,．，]*[%％]?$|^[-－]$/;

/**
 * Keeps a cell from running as a formula by marking it as text with a leading `'`.
 * The answer can repeat text from an untrusted source, and a formula can send the
 * rest of the sheet to a URL, the same leak that rendering images as links prevents.
 */
function asText(cell: string): string {
  return FORMULA_START.test(cell) && !SIGNED_NUMBER.test(cell) ? `'${cell}` : cell;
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
