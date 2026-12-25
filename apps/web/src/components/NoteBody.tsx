import type { ReactNode } from 'react';

interface NoteBodyProps {
  text: string;
  onToggleChecklistLine: (lineIndex: number) => void;
}

const INLINE_TOKEN_REGEX = /(https?:\/\/[^\s<>"']+|#[0-9a-fA-F]{6}\b)/g;
const CHECKLIST_REGEX = /^(\s*(?:-\s*)?)\[([ xX])\]\s+(.*)$/;

function renderInlineTokens(text: string): ReactNode[] {
  const parts = text.split(INLINE_TOKEN_REGEX);
  return parts.map((part, idx) => {
    if (part.startsWith('http://') || part.startsWith('https://')) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-4 break-all hover:opacity-70"
        >
          {part}
        </a>
      );
    }

    if (/^#[0-9a-fA-F]{6}$/.test(part)) {
      return (
        <span key={idx} className="inline-flex items-center gap-1 font-mono text-xs align-baseline">
          <span
            className="inline-block w-2.5 h-2.5 border border-[#141413]/40 shrink-0 translate-y-[1px]"
            style={{ backgroundColor: part }}
            aria-hidden="true"
          />
          <span>{part}</span>
        </span>
      );
    }

    return <span key={idx}>{part}</span>;
  });
}

export function hasChecklist(text: string): boolean {
  return text.split('\n').some((line) => CHECKLIST_REGEX.test(line));
}

export function hasLinks(text: string): boolean {
  return /https?:\/\/[^\s<>"']+/.test(text);
}

export function toggleChecklistInText(text: string, targetLineIndex: number): string {
  const lines = text.split('\n');
  const line = lines[targetLineIndex];
  if (line === undefined) return text;

  const match = line.match(CHECKLIST_REGEX);
  if (!match) return text;

  const [, prefix, state, rest] = match;
  const nextState = state.toLowerCase() === 'x' ? ' ' : 'x';
  lines[targetLineIndex] = `${prefix}[${nextState}] ${rest}`;
  return lines.join('\n');
}

export function NoteBody({ text, onToggleChecklistLine }: NoteBodyProps) {
  // Split fenced ```code``` blocks cleanly
  const segments = text.split(/(```[\s\S]*?```)/g);
  let runningLineIndex = 0;

  return (
    <div className="text-sm leading-relaxed text-[#141413] break-words select-text space-y-2">
      {segments.map((segment, segIdx) => {
        if (!segment) return null;

        if (segment.startsWith('```') && segment.endsWith('```') && segment.length >= 6) {
          const inner = segment.slice(3, -3).replace(/^[a-zA-Z0-9_-]*\r?\n/, '');
          const segLines = segment.split('\n').length - 1;
          runningLineIndex += segLines;
          return (
            <pre
              key={segIdx}
              className="overflow-x-auto border border-[rgba(20,20,19,0.2)] bg-[#141413]/[0.03] px-3 py-2.5 font-mono text-xs leading-relaxed text-[#141413]"
            >
              <code>{inner}</code>
            </pre>
          );
        }

        const lines = segment.split('\n');
        const startLine = runningLineIndex;
        runningLineIndex += lines.length - 1;

        return (
          <div key={segIdx} className="space-y-1">
            {lines.map((line, i) => {
              const absoluteLineIndex = startLine + i;
              const match = line.match(CHECKLIST_REGEX);

              if (match) {
                const checked = match[2].toLowerCase() === 'x';
                const rest = match[3];
                return (
                  <div key={i} className="flex items-start gap-2.5">
                    <button
                      type="button"
                      onClick={() => onToggleChecklistLine(absoluteLineIndex)}
                      aria-pressed={checked}
                      className="mt-0.5 font-mono text-xs leading-none text-[#141413] cursor-pointer select-none shrink-0"
                    >
                      {checked ? '■' : '□'}
                    </button>
                    <span className={checked ? 'line-through text-[#6b6b66]' : ''}>
                      {renderInlineTokens(rest)}
                    </span>
                  </div>
                );
              }

              if (line.length === 0) {
                return <div key={i} className="h-2" />;
              }

              return (
                <p key={i} className="whitespace-pre-wrap">
                  {renderInlineTokens(line)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
