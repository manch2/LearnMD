/** Translates the known levels and leaves any other wording as written. */
export function difficultyLabel(level: string, translate: (key: string) => string): string {
  const key = `difficulty.${level.toLowerCase()}`;
  const label = translate(key);
  return label === key ? level : label;
}
