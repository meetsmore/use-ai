import { describe, expect, test } from 'bun:test';
import { tableToCsv, tableToTsv } from './tableExport';

describe('tableToTsv', () => {
  test('puts cells on tabs and rows on lines', () => {
    expect(tableToTsv({ headers: ['Item', 'Price'], rows: [['A', '1'], ['B', '']] })).toBe('Item\tPrice\nA\t1\nB\t');
  });

  test('keeps a tab or line break inside a cell from starting a new cell or row', () => {
    expect(tableToTsv({ headers: ['a\tb'], rows: [['c\nd']] })).toBe('a b\nc d');
  });

  test('quotes a cell that starts with a quote, which would open a quoted cell', () => {
    expect(tableToTsv({ headers: ['"=A1"', '5" pipe'], rows: [] })).toBe('"""=A1"""\t5" pipe');
  });
});

describe('tableToCsv', () => {
  test('starts with a byte order mark and ends each line with CRLF', () => {
    expect(tableToCsv({ headers: ['品目'], rows: [['配線']] })).toBe('\uFEFF品目\r\n配線\r\n');
  });

  test('quotes separators, quotes and line breaks', () => {
    expect(tableToCsv({ headers: ['h'], rows: [['16,500'], ['5" pipe'], ['a\nb'], ['a;b']] })).toBe(
      '\uFEFFh\r\n"16,500"\r\n"5"" pipe"\r\n"a\nb"\r\n"a;b"\r\n'
    );
  });
});

describe('formula cells', () => {
  const cellOf = (cell: string) => tableToTsv({ headers: [cell], rows: [] });

  for (const cell of ['=1+1', '=HYPERLINK("https://x.test")', '+SUM(A1)', '-cmd|x', '@SUM(A1)', '＝A1', '+81-90-0000-0000', '-1/2',
    '-5% / month', '- none', '-B2', '-1 SUM(A1)', '-1 (SUM(A1))', '-1+A1',
    `@'\\\\x.test\\[b.xlsx]S'!A1`, '@A1=1', '-1=A1', '-1<A1', '-1:A1', `-1='\\\\x.test\\[b.xlsx]S'!A1`, `-1 ('S'!A1)`]) {
    test(`marks ${cell} as text`, () => {
      expect(cellOf(cell)).toBe(`'${cell}`);
      expect(tableToCsv({ headers: [cell], rows: [] })).toContain(`'`);
    });
  }

  test('marks a formula with a line break in it', () => {
    for (const cell of ['+\nHYPERLINK("https://x.test")', '@\nSUM(A1)']) {
      expect(tableToCsv({ headers: [cell], rows: [] })).toContain(`"'${cell[0]}`);
    }
  });

  for (const cell of ['-', '-5%', '+1,500', '-1.5', '--', '-1.5e-3', '-¥1,500', '-3 days', '-10% (YoY)', '-1,500円（税込）', '@name', '@scope/pkg', '090-0000-0000', 'a=b', '(3)']) {
    test(`leaves ${cell} unchanged`, () => {
      expect(cellOf(cell)).toBe(cell);
    });
  }
});
