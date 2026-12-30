/**
 * Variables derived from the brand colours so that they stay legible:
 * - `--color-<name>-solid` / `-solid-hover`: fills that carry text
 * - `--color-on-<name>`: the text colour over those fills
 * - `--color-<name>-accent`: links, focus rings, borders and bars over the page
 * A stylesheet that already defines one of them is left in charge.
 */
export type RGB = [number, number, number];

const WHITE: RGB = [255, 255, 255];
const BLACK: RGB = [0, 0, 0];
const MIN_CONTRAST = 4.5;

export function parseRgb(value: string | undefined | null): RGB | null {
  const parts = value?.trim().split(/[\s,]+/).map(Number);
  return parts?.length === 3 && parts.every(Number.isFinite) ? (parts as RGB) : null;
}

export function contrast(a: RGB, b: RGB): number {
  const luminance = (color: RGB) => {
    const [r, g, bl] = color.map((channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const mix = (base: RGB, target: RGB, amount: number): RGB =>
  base.map((channel, i) => Math.round(channel + (target[i] - channel) * amount)) as RGB;

/** A fill and its text colour. White text may darken the fill a little. */
export function solidColors(base: RGB): { solid: RGB; hover: RGB; on: RGB } {
  for (let amount = 0; amount <= 0.15; amount += 0.03) {
    const solid = mix(base, BLACK, amount);
    if (contrast(solid, WHITE) >= MIN_CONTRAST) return { solid, hover: mix(solid, BLACK, 0.15), on: WHITE };
  }
  return { solid: base, hover: mix(base, WHITE, 0.2), on: BLACK };
}

/** The colour, moved towards black or white until it reads on every background. */
export function accentColor(base: RGB, backgrounds: RGB[]): RGB {
  const target = contrast(backgrounds[0], WHITE) > contrast(backgrounds[0], BLACK) ? WHITE : BLACK;
  for (let amount = 0; amount < 1; amount += 0.04) {
    const color = mix(base, target, amount);
    if (backgrounds.every((background) => contrast(color, background) >= MIN_CONTRAST)) return color;
  }
  return target;
}

const written = new Set<string>();

export function applyBrandColors(root: HTMLElement, isDark: boolean, configured: Record<string, boolean>): void {
  written.forEach((name) => root.style.removeProperty(name));
  written.clear();

  const styles = getComputedStyle(root);
  const read = (name: string) => parseRgb(root.style.getPropertyValue(name) || styles.getPropertyValue(name));
  const page = read('--bg-primary') ?? (isDark ? [17, 24, 39] : WHITE);
  const surface = read('--bg-secondary') ?? page;

  const set = (name: string, value: RGB) => {
    if (styles.getPropertyValue(name).trim()) return;
    root.style.setProperty(name, value.join(' '));
    written.add(name);
  };

  for (const brand of ['primary', 'secondary']) {
    const base = read(`--color-${brand}-500`);
    if (!base) continue;
    const { solid, hover, on } = solidColors(base);
    const tint = read(`--color-${brand}-100`);
    const accent = accentColor(base, tint ? [page, surface, tint] : [page, surface]);
    set(`--color-${brand}-solid`, solid);
    set(`--color-${brand}-solid-hover`, hover);
    set(`--color-on-${brand}`, on);
    set(`--color-${brand}-accent`, accent);
    // Stylesheet rules for links use the 600 and 700 shades.
    if (configured[brand]) {
      root.style.setProperty(`--color-${brand}-600`, accent.join(' '));
      root.style.setProperty(`--color-${brand}-700`, mix(accent, contrast(page, WHITE) > 2 ? BLACK : WHITE, 0.2).join(' '));
    }
  }
}
