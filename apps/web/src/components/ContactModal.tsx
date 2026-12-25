import { useEffect, useState } from 'react';
import { poyoSound } from '../audio/poyoSoundEngine';

interface ContactModalProps {
  open: boolean;
  onClose: () => void;
}

const CONTACT_EMAIL = 'torcelinoariel0412@gmail.com';

const CHANNELS = [
  {
    index: '01',
    label: 'github',
    handle: '@bakayayeto',
    href: 'https://github.com/bakayayeto',
  },
  {
    index: '02',
    label: 'facebook',
    handle: 'ariel.torcelino.69',
    href: 'https://www.facebook.com/ariel.torcelino.69',
  },
  {
    index: '03',
    label: 'instagram',
    handle: '@yayayayieee_t',
    href: 'https://www.instagram.com/yayayayieee_t/',
  },
  {
    index: '04',
    label: 'gmail',
    handle: CONTACT_EMAIL,
    href: `mailto:${CONTACT_EMAIL}`,
  },
  {
    index: '05',
    label: 'portfolio',
    handle: 'portfolio-yaye.vercel.app',
    href: 'https://portfolio-yaye.vercel.app',
  },
];

export function ContactModal({ open, onClose }: ContactModalProps) {
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    if (!open) {
      setCopied(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleCopyEmail = async () => {
    poyoSound.playHoverBlip();
    try {
      await navigator.clipboard.writeText(CONTACT_EMAIL);
    } catch {
      const el = document.createElement('textarea');
      el.value = CONTACT_EMAIL;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/45 p-4 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Creator contact"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-[#fcfcfb] text-[#141413] border border-[#141413]">
        {/* Header */}
        <div className="h-12 px-5 border-b border-[#141413] flex items-center justify-between">
          <div className="flex items-baseline gap-2.5">
            <span className="font-sans text-sm font-medium lowercase tracking-tight">
              contact
            </span>
            <span className="font-mono text-[11px] text-[#6b6b66]">
              ariel torcelino · creator
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close contact dialog"
            className="font-mono text-sm text-[#6b6b66] hover:text-[#141413] cursor-pointer px-1"
          >
            ×
          </button>
        </div>

        {/* Direct Email Row */}
        <div className="px-5 py-4 border-b border-[#141413] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#6b6b66]">
              direct email
            </p>
            <a
              href={`mailto:${CONTACT_EMAIL}`}
              className="mt-1 block font-mono text-xs text-[#141413] hover:underline underline-offset-4 truncate"
            >
              {CONTACT_EMAIL}
            </a>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyEmail()}
            className="h-8 px-3.5 bg-[#141413] text-[#fcfcfb] font-mono text-xs cursor-pointer hover:bg-[#141413]/90 shrink-0"
          >
            {copied ? 'copied' : 'copy'}
          </button>
        </div>

        {/* Channel Index */}
        <ul>
          {CHANNELS.map((ch) => (
            <li
              key={ch.label}
              className="border-b last:border-b-0 border-[rgba(20,20,19,0.2)]"
            >
              <a
                href={ch.href}
                target={ch.href.startsWith('mailto:') ? undefined : '_blank'}
                rel={ch.href.startsWith('mailto:') ? undefined : 'noopener noreferrer'}
                onMouseEnter={() => poyoSound.playHoverBlip()}
                className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#141413]/[0.03]"
              >
                <div className="flex items-baseline gap-3 min-w-0">
                  <span className="font-mono text-[11px] tabular text-[#6b6b66]">
                    {ch.index}
                  </span>
                  <span className="font-sans text-sm lowercase text-[#141413]">
                    {ch.label}
                  </span>
                  <span className="font-mono text-[11px] text-[#6b6b66] truncate">
                    {ch.handle}
                  </span>
                </div>
                <span className="font-mono text-xs text-[#141413] shrink-0" aria-hidden="true">
                  ↗
                </span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
