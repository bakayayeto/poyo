import type { DeviceType } from '../types';

interface DeviceIconProps {
  device?: DeviceType;
  className?: string;
}

export function DeviceIcon({ device, className = 'w-3 h-3' }: DeviceIconProps) {
  if (!device) return null;

  if (device === 'mobile') {
    return (
      <span
        className="inline-flex items-center shrink-0 text-[#6b6b66]"
        title="Sent from mobile"
        aria-label="Sent from mobile"
      >
        <svg
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="square"
          strokeLinejoin="miter"
          className={className}
          aria-hidden="true"
        >
          <rect x="3" y="1" width="6" height="10" />
          <line x1="5.2" y1="9" x2="6.8" y2="9" />
        </svg>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center shrink-0 text-[#6b6b66]"
      title="Sent from desktop"
      aria-label="Sent from desktop"
    >
      <svg
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="square"
        strokeLinejoin="miter"
        className={className}
        aria-hidden="true"
      >
        <rect x="1" y="1.75" width="10" height="6.5" />
        <line x1="6" y1="8.25" x2="6" y2="10.75" />
        <line x1="3.5" y1="10.75" x2="8.5" y2="10.75" />
      </svg>
    </span>
  );
}
