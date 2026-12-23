import React from 'react';
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { act, fireEvent, render } from '@testing-library/react';
import { MarkdownContent } from './MarkdownContent';
import { ChatRenderersContext, type ChatTableData, type UseAIChatRenderers } from './chatRenderers';
import { ThemeContext, defaultTheme } from '../theme';

const TABLE = '| Item | Price |\n| --- | ---: |\n| **Wiring** `E-1` | 16,500 |\n| [Panel](https://x.test) ![pic](https://x.test/p.png) | |';
const DATA: ChatTableData = { headers: ['Item', 'Price'], rows: [['Wiring E-1', '16,500'], ['Panel pic', '']] };

const writeText = mock(async (_text: string) => {});
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const { createObjectURL, revokeObjectURL } = URL;
let saved: { name: string; blob: Blob }[] = [];
let clickSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  // jsdom has neither object URLs nor downloads, so record what would be saved.
  saved = [];
  let current: Blob | undefined;
  URL.createObjectURL = (blob: Blob) => {
    current = blob;
    return 'blob:table';
  };
  URL.revokeObjectURL = () => {};
  clickSpy = spyOn(window.HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: current! });
  });
});

afterEach(() => {
  clickSpy.mockRestore();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

function renderTable(value: UseAIChatRenderers = {}, content = TABLE) {
  const view = render(
    <ChatRenderersContext.Provider value={value}>
      <MarkdownContent content={content} />
    </ChatRenderersContext.Provider>
  );
  return {
    ...view,
    openMenu: () => fireEvent.click(view.getByTestId('table-download-button')),
    choose: (label: string) => act(async () => void fireEvent.click(view.getByText(label))),
  };
}

describe('table in an answer', () => {
  test('copies the cell text without markdown, as tab-separated text', async () => {
    const { getByTestId } = renderTable();

    await act(async () => void fireEvent.click(getByTestId('table-copy-button')));

    expect(writeText.mock.calls).toEqual([['Item\tPrice\nWiring E-1\t16,500\nPanel pic\t']]);
  });

  test('copies what a cell shows: HTML as written, and no footnote number', async () => {
    const { getByTestId } = renderTable({}, '| a |\n| - |\n| 16,500[^1] |\n| List<String> |\n\n[^1]: Tax included');

    await act(async () => void fireEvent.click(getByTestId('table-copy-button')));

    expect(writeText.mock.calls).toEqual([['a\n16,500\nList<String>']]);
  });

  test('downloads CSV from the menu and closes it', async () => {
    const { openMenu, choose, queryByRole, getByTestId } = renderTable();
    expect(queryByRole('menu')).toBeNull();

    openMenu();
    await choose('CSV (.csv)');

    expect(queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(getByTestId('table-download-button'));
    expect(saved.map((file) => file.name)).toEqual(['table.csv']);
    // Blob.text() drops the byte order mark, so compare from the bytes.
    const bytes = new Uint8Array(await saved[0].blob.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toBe('Item,Price\r\nWiring E-1,"16,500"\r\nPanel pic,\r\n');
  });

  test('offers registered formats after CSV and gives them the table', async () => {
    const toBlob = mock(async (_table: ChatTableData) => new Blob(['xlsx']));
    const { openMenu, choose, getAllByRole } = renderTable({
      tableExporters: { xlsx: { label: 'Excel (.xlsx)', toBlob } },
    });

    openMenu();
    expect(getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['CSV (.csv)', 'Excel (.xlsx)']);
    await choose('Excel (.xlsx)');

    expect(toBlob.mock.calls).toEqual([[DATA]]);
    expect(saved.map((file) => file.name)).toEqual(['table.xlsx']);
  });

  test('a registered csv replaces the built-in one', async () => {
    const { openMenu, choose, getAllByRole } = renderTable({
      tableExporters: { csv: { label: 'My CSV', toBlob: () => new Blob(['mine']) } },
    });

    openMenu();
    expect(getAllByRole('menuitem')).toHaveLength(1);
    await choose('My CSV');

    expect(await saved[0].blob.text()).toBe('mine');
  });

  test('saves nothing and keeps the answer when an exporter fails', async () => {
    const { openMenu, choose, container } = renderTable({
      tableExporters: {
        xlsx: { label: 'Excel', toBlob: () => { throw new Error('broken'); } },
      },
    });

    openMenu();
    await choose('Excel');

    expect(saved).toEqual([]);
    expect(container.querySelector('table')).not.toBeNull();
  });

  test('Escape closes the menu without reaching the page around the chat', () => {
    const onKeyDown = mock(() => {});
    const { getByTestId, queryByRole } = render(
      <div onKeyDown={onKeyDown}>
        <MarkdownContent content={TABLE} />
      </div>
    );
    const button = getByTestId('table-download-button');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');

    // `fireEvent.click` does not focus the button, as in Safari, so this only
    // works because the menu takes the focus.
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    expect(queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  test('uses the alignment of the markdown and the header background of the theme', () => {
    const { container } = render(
      <ThemeContext.Provider value={{ ...defaultTheme, tableHeaderBackground: 'rgb(1, 2, 3)' }}>
        <MarkdownContent content={TABLE} />
      </ThemeContext.Provider>
    );

    const [item, price] = container.querySelectorAll('th');
    expect([item.style.textAlign, price.style.textAlign]).toEqual(['left', 'right']);
    expect(container.querySelectorAll('td')[1].style.textAlign).toBe('right');
    expect(item.style.background).toBe('rgb(1, 2, 3)');
  });

  test('keeps the table, its cells and an open menu while rows stream in', () => {
    const { container, getByTestId, getByRole, rerender } = render(<MarkdownContent content={'| a |\n| - |\n| one |'} />);
    const table = container.querySelector('table');
    const text = container.querySelector('td')!.firstChild;
    fireEvent.click(getByTestId('table-download-button'));
    const menu = getByRole('menu');

    rerender(<MarkdownContent content={'| a |\n| - |\n| one |\n| two |\n\nDone.'} />);

    expect(container.querySelectorAll('td')).toHaveLength(2);
    expect(container.querySelector('table')).toBe(table);
    expect(container.querySelector('td')!.firstChild).toBe(text);
    expect(getByRole('menu')).toBe(menu);
  });
});
