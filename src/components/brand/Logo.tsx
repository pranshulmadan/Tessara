export interface LogoProps {
  readonly size?: number;
  readonly className?: string;
}

/**
 * Tessara keystone mark: three stones of an arch's keystone, with a "T"
 * carved into the gaps between them. Designed to remain legible at 16px.
 */
export default function Logo({ size = 28, className }: LogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      width={size}
      height={size}
      aria-hidden="true"
      className={className}
    >
      <path
        fill="#c26f17"
        d="M8 14.5A1.5 1.5 0 0 1 6.5 13L6.2 10.6A3 3 0 0 1 9.2 7.6A45 45 0 0 1 38.8 7.6A3 3 0 0 1 41.8 10.6L41.5 13A1.5 1.5 0 0 1 40 14.5Z"
      />
      <path
        fill="#19897b"
        d="M19.75 20H8.9A1.5 1.5 0 0 0 7.45 21.8A40 40 0 0 0 15.4 40.8A2 2 0 0 0 17.2 42H19.75A1.5 1.5 0 0 0 21.25 40.5V21.5A1.5 1.5 0 0 0 19.75 20Z"
      />
      <path
        fill="#19897b"
        d="M28.25 20H39.1A1.5 1.5 0 0 1 40.55 21.8A40 40 0 0 1 32.6 40.8A2 2 0 0 1 30.8 42H28.25A1.5 1.5 0 0 1 26.75 40.5V21.5A1.5 1.5 0 0 1 28.25 20Z"
      />
    </svg>
  );
}
