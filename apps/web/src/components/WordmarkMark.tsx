/**
 * The mark from docs/brand: five bars with a dot where the vocal bar would be.
 * Drawn in currentColor so the primary token, not a copied hex, decides it.
 */
export function WordmarkMark({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 128 128"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <g fill="currentColor">
        <rect x="9" y="40" width="18" height="48" rx="9" />
        <rect x="35" y="18" width="18" height="92" rx="9" />
        <circle cx="64" cy="64" r="9" />
        <rect x="75" y="28" width="18" height="72" rx="9" />
        <rect x="101" y="46" width="18" height="36" rx="9" />
      </g>
    </svg>
  );
}
