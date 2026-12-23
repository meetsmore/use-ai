import type { ChatTableData } from '../components/chatRenderers';

/**
 * A cell a spreadsheet would run as a formula: anything after `=`, and a
 * function call or DDE command after `@`, `+` or `-`. The full-width forms count
 * too, since a Japanese Excel reads them the same way. Plain signed values such as
 * `+1,500`, `-5%` or `-` do not match.
 */
const FORMULA = /^(?:[=＝]|[@+\-＠＋－].*[(|])/;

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

/** Tab-separated text, which pastes into a spreadsheet as cells. */
export function tableToTsv(table: ChatTableData): string {
  return lines(table, (cells) => cells.map((cell) => asText(cell.replace(/\s+/g, ' '))).join('\t'), '\n');
}

function csvCell(cell: string): string {
  const text = asText(cell);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180 CSV with a byte order mark, without which Excel misreads non-ASCII text. */
export function tableToCsv(table: ChatTableData): string {
  return `\uFEFF${lines(table, (cells) => cells.map(csvCell).join(','), '\r\n')}\r\n`;
}

/** Saves a blob as a file, as a click on a download link would. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // After the click's task, so the browser has started reading the blob.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
