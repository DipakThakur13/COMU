/*
 * Icons.
 *
 * COMU's own set (glyphs.ts), drawn on one 16-unit grid in the Instrument language. Every glyph
 * draws with `currentColor`, so an icon inherits the theme token of whatever it sits in, and status
 * glyphs differ by shape as well as colour. Nothing is fetched at runtime: the glyphs are constants
 * compiled into the bundle.
 */
import styles from "./primitives.module.css";
import { GLYPHS, GlyphName } from "./glyphs.js";

export type IconName = GlyphName;

export interface IconProps {
  name: IconName;
  /** Accessible name. Omit only when the icon is decorative and adjacent text already says it. */
  label?: string;
  size?: number;
  className?: string;
  spin?: boolean;
}

export function Icon({ name, label, size = 14, className, spin }: IconProps) {
  return (
    <svg
      className={[styles.icon, spin ? styles.spin : "", className].filter(Boolean).join(" ")}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden={label ? undefined : true}
      role={label ? "img" : undefined}
      aria-label={label}
      focusable="false"
      // Build-time constant from glyphs.ts, never runtime or model-supplied content.
      dangerouslySetInnerHTML={{ __html: GLYPHS[name] ?? "" }}
    />
  );
}
