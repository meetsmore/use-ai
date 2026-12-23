import React, { useState } from 'react';
import { useTheme } from '../../theme';

interface HeaderIconButtonProps {
  testId: string;
  label: string;
  /** Set on a button that opens a menu. Keeps the hover look while the menu is open. */
  expanded?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

/** A 28px icon-only button for the chat header and its history menu. */
export function HeaderIconButton({ testId, label, expanded, disabled = false, onClick, children }: HeaderIconButtonProps) {
  const theme = useTheme();
  const [hovered, setHovered] = useState(false);
  const highlighted = expanded || (hovered && !disabled);

  return (
    <button
      type="button"
      data-testid={testId}
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: '28px',
        height: '28px',
        flexShrink: 0,
        padding: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: highlighted ? theme.hoverBackground : 'transparent',
        color: highlighted ? theme.textColor : theme.secondaryTextColor,
        border: 'none',
        borderRadius: '4px',
        cursor: disabled ? 'default' : 'pointer',
        transition: 'all 0.2s',
      }}
    >
      {children}
    </button>
  );
}

export function PlusIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 3.5V12.5M3.5 8H12.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round"/>
    </svg>
  );
}

export function TrashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2 4H14M6.5 7V11M9.5 7V11M3 4L4 13C4 13.5304 4.21071 14.0391 4.58579 14.4142C4.96086 14.7893 5.46957 15 6 15H10C10.5304 15 11.0391 14.7893 11.4142 14.4142C11.7893 14.0391 12 13.5304 12 13L13 4M5.5 4V2.5C5.5 2.23478 5.60536 1.98043 5.79289 1.79289C5.98043 1.60536 6.23478 1.5 6.5 1.5H9.5C9.76522 1.5 10.0196 1.60536 10.2071 1.79289C10.3946 1.98043 10.5 2.23478 10.5 2.5V4" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}
