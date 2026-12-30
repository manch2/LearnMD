/**
 * Brand-aware class names. The fallbacks apply where no ThemeProvider has
 * derived the variables yet.
 */
export const primaryFill =
  'bg-[rgb(var(--color-primary-solid,var(--color-primary-500)))] text-[rgb(var(--color-on-primary,255_255_255))]';

export const focusRing =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[rgb(var(--color-primary-accent,var(--color-primary-500)))]';

export const primaryButton = `${primaryFill} hover:bg-[rgb(var(--color-primary-solid-hover,var(--color-primary-600)))] ${focusRing}`;

export const primaryText = 'text-[rgb(var(--color-primary-accent,var(--color-primary-600)))]';

export const primaryBorder = 'border-[rgb(var(--color-primary-accent,var(--color-primary-500)))]';

export const primaryBar = 'bg-[rgb(var(--color-primary-accent,var(--color-primary-500)))]';

export const primaryTint = 'bg-[rgb(var(--color-primary-100))] dark:bg-[rgb(var(--color-primary-100))]';

export const primaryPill = `${primaryTint} ${primaryText}`;
