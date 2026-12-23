import type { ChatTableData } from '../components/chatRenderers';

/**
 * A cell a spreadsheet would run as a formula: anything after `=`, a function call
 * or DDE command after `@`, and the same or a calculation after `+` or `-`, which
 * turns the phone number `+81-90-0000-0000` into a negative number. The full-width
 * forms count too, since a Japanese Excel reads them the same way. Plain signed
 * values such as `+1,500`, `-5%` or `-` do not match.
 */
const FORMULA = /^(?:[=＝]|[@＠].*[(|]|[+\-＋－].*[(|+\-*/^&＋－])/;

/**
 * Keeps a cell from running as a formula by marking it as text with a leading `'`.
 * The answer can repeat text from an untrusted source, and a formula can send the
 * rest of the sheet to a URL, the same leak that rendering images as links prevents.
 */
function asText(cell: string): string {
  return FORMULA.test(cell) ? `'${cell}` : cell;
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
  const text = asText(cell);
  return /[",\r\n]/.test(text) ? quoted(text) : text;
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
