import React from 'react';

interface ManaSymbolProps {
  symbol: string;
  size?: 'xs' | 'sm' | 'md';
}

const SIZE_CLASSES: Record<NonNullable<ManaSymbolProps['size']>, string> = {
  xs: 'w-3.5 h-3.5 text-[9px]',
  sm: 'w-4 h-4 text-[10px]',
  md: 'w-5 h-5 text-xs',
};

const COLOR_STYLES: Record<string, { bg: string; text: string; ring: string }> = {
  W: {
    bg: 'bg-[#f6f1d3]',
    text: 'text-[#2b2618]',
    ring: 'ring-[#c5b882]',
  },
  U: {
    bg: 'bg-[#b3dcf5]',
    text: 'text-[#0c2d48]',
    ring: 'ring-[#5fa8d3]',
  },
  B: {
    bg: 'bg-[#beb5bd]',
    text: 'text-[#18131a]',
    ring: 'ring-[#6f6370]',
  },
  R: {
    bg: 'bg-[#f4b393]',
    text: 'text-[#3d1109]',
    ring: 'ring-[#d96b43]',
  },
  G: {
    bg: 'bg-[#a7dbb8]',
    text: 'text-[#0f331c]',
    ring: 'ring-[#4ea86e]',
  },
  C: {
    bg: 'bg-[#cbd5e1]',
    text: 'text-[#1e293b]',
    ring: 'ring-[#94a3b8]',
  },
  T: {
    bg: 'bg-[#cbd5e1]',
    text: 'text-[#0f172a]',
    ring: 'ring-[#94a3b8]',
  },
};

export const ManaSymbol: React.FC<ManaSymbolProps> = ({ symbol, size = 'sm' }) => {
  const clean = symbol.replace(/[{}]/g, '').trim().toUpperCase();
  const style = COLOR_STYLES[clean] ?? {
    bg: 'bg-[#d6dce5]',
    text: 'text-[#111827]',
    ring: 'ring-[#94a3b8]',
  };

  return (
    <span
      title={`{${clean}}`}
      className={`inline-flex items-center justify-center rounded-full font-mono font-bold leading-none ring-1 shadow-sm select-none shrink-0 ${SIZE_CLASSES[size]} ${style.bg} ${style.text} ${style.ring}`}
    >
      {clean === 'T' ? (
        <svg
          viewBox="0 0 16 16"
          className="w-2.5 h-2.5 fill-current"
          aria-hidden="true"
        >
          <path d="M9.5 2.5a5 5 0 0 0-6 4.9h1.8a3.2 3.2 0 0 1 4.2-3v2.1l3.6-2.9L9.5.7v1.8zM5 10.5l6-5 1.3 1.5-6 5L5 10.5z" />
        </svg>
      ) : clean === 'W' ? (
        <svg viewBox="0 0 16 16" className="w-2.5 h-2.5 fill-current" aria-hidden="true">
          <circle cx="8" cy="8" r="3" />
          <path d="M8 1v2.2M8 12.8V15M1 8h2.2M12.8 8H15M3.1 3.1l1.6 1.6M11.3 11.3l1.6 1.6M12.9 3.1l-1.6 1.6M4.7 11.3l-1.6 1.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      ) : clean === 'U' ? (
        <svg viewBox="0 0 16 16" className="w-2.5 h-2.5 fill-current" aria-hidden="true">
          <path d="M8 2C8 2 3.5 7.2 3.5 10.3a4.5 4.5 0 0 0 9 0C12.5 7.2 8 2 8 2zm-1.2 9.8a2.2 2.2 0 0 1-1.5-2.1c0-.5.4-.5.6-.1.3.7 1 1.2 1.6 1.4.4.1.2.9-.7.8z" />
        </svg>
      ) : clean === 'B' ? (
        <svg viewBox="0 0 16 16" className="w-2.5 h-2.5 fill-current" aria-hidden="true">
          <path d="M8 2a5 5 0 0 0-5 5c0 1.9 1.1 3.5 2.6 4.3V14h1.6v-1.5h1.6V14h1.6v-2.7C11.9 10.5 13 8.9 13 7a5 5 0 0 0-5-5zm-2 5.8a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4zm4 0a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4z" />
        </svg>
      ) : clean === 'R' ? (
        <svg viewBox="0 0 16 16" className="w-2.5 h-2.5 fill-current" aria-hidden="true">
          <path d="M8.8 1.5C6.2 4.1 4 6.6 4 9.5A4.2 4.2 0 0 0 8.2 14a4 4 0 0 0 4-4.1c0-2.1-1.3-3.6-2.2-4.7-.2 1.1-.8 1.7-1.6 1.9.6-1.6.9-3.6.4-5.6z" />
        </svg>
      ) : clean === 'G' ? (
        <svg viewBox="0 0 16 16" className="w-2.5 h-2.5 fill-current" aria-hidden="true">
          <path d="M8 1.8L4.2 7h2.1L3.5 11h3.6v3.2h1.8V11h3.6L9.7 7h2.1L8 1.8z" />
        </svg>
      ) : (
        <span>{clean}</span>
      )}
    </span>
  );
};

export const ManaCostRow: React.FC<{ manaCost?: string; size?: 'xs' | 'sm' | 'md' }> = ({
  manaCost,
  size = 'sm',
}) => {
  if (!manaCost) return null;
  const matches = Array.from(manaCost.matchAll(/\{([^}]+)\}/g)).map((m) => m[1]);
  if (matches.length === 0) return null;

  return (
    <span className="inline-flex items-center gap-0.5 shrink-0">
      {matches.map((sym, idx) => (
        <ManaSymbol key={`${sym}_${idx}`} symbol={sym} size={size} />
      ))}
    </span>
  );
};

export const OracleTextView: React.FC<{
  text?: string;
  size?: 'xs' | 'sm';
  className?: string;
}> = ({ text, size = 'xs', className = '' }) => {
  if (!text) return null;

  const lines = text.split(/\r?\n/);

  return (
    <div className={`space-y-1 ${className}`}>
      {lines.map((line, lIdx) => {
        const parts = line.split(/(\{[^}]+\})/g);
        return (
          <p key={lIdx} className="leading-snug">
            {parts.map((part, pIdx) => {
              if (/^\{[^}]+\}$/.test(part)) {
                return (
                  <span key={pIdx} className="inline-block align-middle mx-0.5">
                    <ManaSymbol symbol={part} size={size} />
                  </span>
                );
              }
              return <React.Fragment key={pIdx}>{part}</React.Fragment>;
            })}
          </p>
        );
      })}
    </div>
  );
};
