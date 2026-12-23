import React, { useState } from 'react';
import { useTheme } from '../../theme';

interface HeaderIconButtonProps {
  testId: string;
  label: string;
  /** Set on a button that opens a menu. Keeps the hover look while the menu is open. */
  expanded?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

/** A 28px icon-only button for the chat header and its history menu. */
export function HeaderIconButton({ testId, label, expanded, onClick, children }: HeaderIconButtonProps) {
  const theme = useTheme();
  const [hovered, setHovered] = useState(false);
  const highlighted = expanded || hovered;

  return (
    <button
      type="button"
      data-testid={testId}
      title={label}
      aria-label={label}
      aria-expanded={expanded}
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
        cursor: 'pointer',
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
