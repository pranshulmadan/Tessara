export interface LogoProps {
  readonly size?: number;
  readonly className?: string;
}

/**
 * Tessara mosaic mark: a 3x3 grid of colored tiles with the top-right tile
 * slightly offset. Designed to remain legible at both 16px and 28px.
 */
export default function Logo({ size = 28, className }: LogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="3" y="4" width="7" height="7" rx="1.5" fill="#0d9488" />
      <rect x="12.5" y="4" width="7" height="7" rx="1.5" fill="#2563eb" />
      <rect
        x="23"
        y="2"
        width="7"
        height="7"
        rx="1.5"
        fill="#f59e0b"
        transform="rotate(10 26.5 5.5)"
      />
      <rect x="3" y="13.5" width="7" height="7" rx="1.5" fill="#2563eb" />
      <rect x="12.5" y="13.5" width="7" height="7" rx="1.5" fill="#14b8a6" />
      <rect x="22" y="13.5" width="7" height="7" rx="1.5" fill="#3b82f6" />
      <rect x="3" y="23" width="7" height="7" rx="1.5" fill="#6366f1" />
      <rect x="12.5" y="23" width="7" height="7" rx="1.5" fill="#0d9488" />
      <rect x="22" y="23" width="7" height="7" rx="1.5" fill="#2563eb" />
    </svg>
  );
}
