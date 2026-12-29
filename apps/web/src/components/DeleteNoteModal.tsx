import { useEffect, useRef } from 'react';
import type { NoteItem } from '../types';

interface DeleteNoteModalProps {
  note: NoteItem | null;
  onClose: () => void;
  onDeleteForEveryone: (note: NoteItem) => void;
  onDeleteForSelf: (note: NoteItem) => void;
}

export function DeleteNoteModal({
  note,
  onClose,
  onDeleteForEveryone,
  onDeleteForSelf,
}: DeleteNoteModalProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!note) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [note]);

  if (!note) return null;

  const snippet = note.text.replace(/\s+/g, ' ').trim();
  const authorLabel = note.sender === 'you' ? 'you' : note.senderName || 'peer';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Delete message options"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-sm bg-[#fcfcfb] text-[#141413] border border-[#141413]">
        {/* Header */}
        <div className="h-11 px-4 border-b border-[#141413] flex items-center justify-between">
          <span className="font-sans text-sm font-medium lowercase tracking-tight">
            {note.parentId ? 'delete reply' : 'delete message'}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close delete dialog"
            className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
          >
            ×
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4">
          {snippet && (
            <div className="pl-3 border-l border-[rgba(20,20,19,0.28)]">
              <p className="font-mono text-[10px] text-[#6b6b66] mb-0.5">
                {authorLabel}
              </p>
              <p className="text-xs text-[#6b6b66] line-clamp-2 break-words">
                {snippet}
              </p>
            </div>
          )}

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => onDeleteForEveryone(note)}
              className="w-full text-left px-3.5 py-3 bg-[#141413] text-[#fcfcfb] hover:bg-[#141413]/90 cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between font-mono text-xs">
                <span>delete for everyone</span>
                <span aria-hidden="true">→</span>
              </div>
              <p className="mt-1 font-mono text-[10px] text-[#fcfcfb]/70 leading-relaxed">
                replaces this message with &ldquo;deleted a message&rdquo; for all peers
              </p>
            </button>

            <button
              type="button"
              onClick={() => onDeleteForSelf(note)}
              className="w-full text-left px-3.5 py-3 border border-[#141413] bg-[#fcfcfb] text-[#141413] hover:bg-[#141413]/5 cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between font-mono text-xs">
                <span>delete for yourself</span>
                <span aria-hidden="true">×</span>
              </div>
              <p className="mt-1 font-mono text-[10px] text-[#6b6b66] leading-relaxed">
                removes it from this device only · other peers keep it
              </p>
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[rgba(20,20,19,0.2)] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="font-mono text-xs text-[#6b6b66] hover:text-[#141413] underline underline-offset-4 cursor-pointer"
          >
            cancel
          </button>
        </div>
      </div>
    </div>
  );
}
