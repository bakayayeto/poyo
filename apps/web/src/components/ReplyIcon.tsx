interface ReplyIconProps {
  className?: string;
  title?: string;
}

export function ReplyIcon({
  className = 'w-3 h-3',
  title = 'Reply to message',
}: ReplyIconProps) {
  return (
    <span
      className="inline-flex items-center shrink-0 text-[#6b6b66]"
      title={title}
      aria-label={title}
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
        <path d="M2.5 2V7.5H9.5" />
        <path d="M7.25 5.25L9.5 7.5L7.25 9.75" />
      </svg>
    </span>
  );
}
