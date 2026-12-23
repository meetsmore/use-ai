import React, { useEffect, useRef } from 'react';
import { useStrings, useTheme } from '../theme';
import { useDropdownState } from '../hooks/useDropdownState';
import { downloadBlob, tableToCsv, tableToTsv } from '../utils/tableExport';
import { useChatRenderers, type ChatTableData, type ChatTableExporter } from './chatRenderers';
import { CopyButton } from './CopyButton';

/** Above the backdrop of `useDropdownState`, which closes the menu on a click outside. */
const MENU_Z_INDEX = 1003;

async function exportTable(table: ChatTableData, extension: string, exporter: ChatTableExporter) {
  try {
    downloadBlob(await exporter.toBlob(table), `table.${extension}`);
  } catch (error) {
    console.error(`[useAI] Could not export the table as "${extension}":`, error);
  }
}

function DownloadMenu({ table }: { table: ChatTableData }) {
  const theme = useTheme();
  const strings = useStrings();
  const { tableExporters } = useChatRenderers();
  const { isOpen, toggle, close, Backdrop } = useDropdownState({ backdropZIndex: MENU_Z_INDEX - 1 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    // Under the last table of an answer the menu opens below the visible messages.
    menuRef.current?.scrollIntoView({ block: 'nearest' });
    // Escape only reaches the menu from inside it, and Safari does not focus a
    // button that is clicked.
    menuRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [isOpen]);

  // The focus is on a menu item, which is about to go away.
  const closeAndRefocus = () => {
    close();
    buttonRef.current?.focus({ preventScroll: true });
  };

  const exporters: Record<string, ChatTableExporter> = {
    csv: {
      label: strings.table.csv,
      toBlob: (data) => new Blob([tableToCsv(data)], { type: 'text/csv;charset=utf-8' }),
    },
    ...tableExporters,
  };

  return (
    <div
      style={{ position: 'relative' }}
      onKeyDown={(e) => {
        if (isOpen && e.key === 'Escape') {
          // The menu takes this Escape; whatever contains the chat stays open.
          e.stopPropagation();
          closeAndRefocus();
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        data-testid="table-download-button"
        onClick={toggle}
        title={strings.table.download}
        aria-label={strings.table.download}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '26px',
          height: '26px',
          padding: 0,
          border: 'none',
          borderRadius: '6px',
          background: 'transparent',
          color: theme.secondaryTextColor,
          cursor: 'pointer',
        }}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v12M7 10l5 5 5-5M4 21h16" />
        </svg>
      </button>
      {Backdrop}
      {isOpen && (
        <div
          ref={menuRef}
          role="menu"
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            zIndex: MENU_Z_INDEX,
            minWidth: '150px',
            padding: '4px 0',
            background: theme.backgroundColor,
            border: `1px solid ${theme.borderColor}`,
            borderRadius: '4px',
            boxShadow: theme.dropdownShadow,
          }}
        >
          {Object.entries(exporters).map(([extension, exporter]) => (
            <button
              key={extension}
              type="button"
              role="menuitem"
              onClick={() => {
                closeAndRefocus();
                void exportTable(table, extension, exporter);
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = theme.hoverBackground; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
              style={{
                display: 'block',
                width: '100%',
                padding: '6px 12px',
                border: 'none',
                background: 'transparent',
                color: theme.textColor,
                fontFamily: 'inherit',
                fontSize: '13px',
                textAlign: 'left',
                whiteSpace: 'nowrap',
                cursor: 'pointer',
              }}
            >
              {exporter.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A table in an answer, with copy and download under it. */
export function MarkdownTable({ table, children }: { table: ChatTableData; children?: React.ReactNode }) {
  const theme = useTheme();
  const strings = useStrings();
  return (
    <div style={{ margin: '0.5em 0' }}>
      <div style={{ overflowX: 'auto', border: `1px solid ${theme.borderColor}` }}>
        <table style={{ borderCollapse: 'collapse', fontSize: '0.9em', width: '100%' }}>
          {children}
        </table>
      </div>
      {/* Outside the scrolling box, which would clip the menu. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '2px', marginTop: '4px' }}>
        <CopyButton
          getText={() => tableToTsv(table)}
          label={strings.table.copy}
          copiedLabel={strings.table.copied}
          testId="table-copy-button"
        />
        <DownloadMenu table={table} />
      </div>
    </div>
  );
}

interface CellProps {
  /** Holds the column's alignment (`| ---: |`) when the markdown sets one. */
  style?: React.CSSProperties;
  children?: React.ReactNode;
}

export function MarkdownTableHeaderCell({ style, children }: CellProps) {
  const theme = useTheme();
  return (
    <th
      style={{
        padding: '0.4em 0.6em',
        background: theme.tableHeaderBackground,
        textAlign: style?.textAlign ?? 'left',
        fontWeight: 600,
      }}
    >
      {children}
    </th>
  );
}

export function MarkdownTableCell({ style, children }: CellProps) {
  const theme = useTheme();
  return (
    <td
      style={{
        padding: '0.4em 0.6em',
        borderTop: `1px solid ${theme.borderColor}`,
        textAlign: style?.textAlign,
      }}
    >
      {children}
    </td>
  );
}
