import React from 'react';
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, fireEvent, render } from '@testing-library/react';
import { CopyButton } from './CopyButton';

const writeText = mock(async (_text: string) => {});
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

beforeEach(() => {
  writeText.mockReset();
  writeText.mockImplementation(async () => {});
  setClipboard({ writeText });
});

afterEach(() => {
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

function renderButton(getText = () => 'text') {
  const { getByTestId } = render(
    <CopyButton getText={getText} label="Copy" copiedLabel="Copied" testId="copy" />
  );
  const button = getByTestId('copy');
  return { button, click: () => act(async () => void fireEvent.click(button)) };
}

describe('CopyButton', () => {
  test('copies the text as it is at the time of the click', async () => {
    let text = 'before';
    const { click } = renderButton(() => text);
    text = 'after';

    await click();

    expect(writeText.mock.calls).toEqual([['after']]);
  });

  test('says that it copied, for tooltip and screen reader', async () => {
    const { button, click } = renderButton();
    expect(button.getAttribute('aria-label')).toBe('Copy');

    await click();

    expect(button.getAttribute('aria-label')).toBe('Copied');
    expect(button.title).toBe('Copied');
  });

  test('does not claim to have copied when the browser refuses', async () => {
    writeText.mockImplementation(async () => {
      throw new Error('denied');
    });
    const { button, click } = renderButton();

    await click();

    expect(button.getAttribute('aria-label')).toBe('Copy');
  });

  test('does not throw when there is no clipboard (insecure origin)', async () => {
    setClipboard(undefined);
    const { button, click } = renderButton();

    await click();

    expect(button.getAttribute('aria-label')).toBe('Copy');
  });
});
