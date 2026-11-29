import styles from "./primitives.module.css";

/**
 * The COMU lockup, drawn in the theme's own ink with the caret in the signal colour.
 *
 * The same geometry as brand/comu-logo.svg; only the colours differ, because inside VS Code the
 * mark must follow the theme (light, dark, high contrast) rather than carry fixed brand colours.
 */
export function BrandLockup({ height = 28, title = "COMU" }: { height?: number; title?: string }) {
  return (
    <svg
      className={styles.brand}
      height={height}
      viewBox="6.5 8 200.5 48"
      role="img"
      aria-label={title}
      fill="none"
      stroke="currentColor"
      strokeWidth={9}
    >
      <path d="M42.21 17.45A19 19 0 1 0 42.21 46.55" />
      <rect className={styles.brandCaret} x="39" y="25" width="9" height="14" stroke="none" />
      <circle cx="79.5" cy="32" r="19" />
      <path d="M117.5 54.5V25A11 11 0 0 1 139.5 25V54.5M139.5 25A11 11 0 0 1 161.5 25V54.5" />
      <path d="M180.5 9.5V39A11 11 0 0 0 202.5 39M202.5 9.5V54.5" />
    </svg>
  );
}
