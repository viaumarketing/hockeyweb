/** The platform's mark: a puck on ice. */
export function PlatformMark({ size = 30 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden>
      <rect width="32" height="32" rx="8" fill="#e11d48" />
      <ellipse cx="16" cy="19" rx="9" ry="4" fill="#0b1f3a" />
      <rect x="7" y="13.5" width="18" height="5.5" fill="#0b1f3a" />
      <ellipse cx="16" cy="13.5" rx="9" ry="4" fill="#1e3a5f" />
    </svg>
  );
}
