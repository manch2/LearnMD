/** Proof that a build holds nothing of what was not selected. */

function trimEnd(text: string): string {
  let end = text.length;
  while (end > 0 && /[\s.,]/.test(text[end - 1])) end--;
  return text.slice(0, end);
}

/**
 * Stretches of plain prose from a source file: long enough to be distinctive and
 * free of Markdown or JSX punctuation, so a build keeps them as they are.
 */
export function fragments(source: string): string[] {
  return source
    .split(/[\n\r*_`~[\](){}<>#|!"'\\=:;]+/)
    .map((part) => trimEnd(part.replace(/^[\s\-+.,\d]+/, '')))
    .filter((part) => part.length >= 30 && part.split(' ').length >= 4);
}

/** Minifiers may write non-ASCII characters as escapes. */
export const unescapeText = (text: string) =>
  text.replace(/\\u\{?([0-9a-fA-F]{4})\}?|\\x([0-9a-fA-F]{2})/g, (_, u, x) => String.fromCharCode(parseInt(u ?? x, 16)));

export interface Source {
  /** Shown in messages. */
  name: string;
  text: string;
}

export interface Leak {
  source: string;
  text: string;
  /** Also written in shared code of the site, so it cannot be left out. */
  shared: boolean;
}

export function findLeaks(output: string, excluded: Source[], selected: string, shared: string): Leak[] {
  const leaks: Leak[] = [];
  const seen = new Set<string>();
  for (const { name, text } of excluded) {
    for (const fragment of fragments(text)) {
      if (seen.has(fragment) || selected.includes(fragment) || !output.includes(fragment)) continue;
      seen.add(fragment);
      leaks.push({ source: name, text: fragment, shared: shared.includes(fragment) });
    }
  }
  return leaks;
}
