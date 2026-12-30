import type { Tag } from './mdx.js';
import { lineAt } from './mdx.js';

const COMMON_LANGUAGES = ['en', 'es', 'pt', 'fr', 'de', 'it'];

const countWords = (text: string) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

/**
 * Words a reader has to read: no frontmatter or code (both already blanked in
 * `masked`), no quizzes, no tags and no link lists. Translations of the same text
 * count once: shared words plus the longest language.
 */
export function countProse(masked: string, tags: Tag[], languages: string[] = []): number {
  const isLanguage = new Set([...COMMON_LANGUAGES, ...languages.map((l) => l.toLowerCase())]);
  const buckets = new Map<string, string>();
  const open: string[] = [];
  let quiz = 0;
  let last = 0;
  const take = (end: number) => {
    const language = open[open.length - 1] ?? '';
    if (quiz === 0) buckets.set(language, (buckets.get(language) ?? '') + ' ' + masked.slice(last, end));
  };
  for (const tag of tags) {
    take(tag.start);
    last = tag.end;
    if (tag.selfClosing) continue;
    if (tag.name === 'Quiz') quiz += tag.closing ? -1 : 1;
    else if (isLanguage.has(tag.name)) {
      if (tag.closing) open.pop();
      else open.push(tag.name);
    }
  }
  take(masked.length);

  const clean = (text: string) =>
    text
      // List items that start with a link, and reference definitions, are link lists.
      .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\*\*|_)?(?:\[[^\]\n]*\]\(|<?https?:\/\/).*$/gm, '')
      .replace(/^[ \t]*\[[^\]\n]+\]:[ \t]+\S+.*$/gm, '')
      .replace(/\]\([^)\n]*\)/g, ']')
      .replace(/<?https?:\/\/\S+/g, '')
      .replace(/\{[^{}\n]*\}/g, '');

  const shared = countWords(clean(buckets.get('') ?? ''));
  buckets.delete('');
  return shared + Math.max(0, ...[...buckets.values()].map((text) => countWords(clean(text))));
}

const normalize = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[*_`#]/g, '').toLowerCase().trim();

/** Headings, `<Title>` contents and callout titles, in document order. */
function headings(source: string, masked: string, tags: Tag[]): Array<{ index: number; text: string }> {
  const found: Array<{ index: number; text: string }> = [];
  const lines = source.split('\n');
  for (const match of masked.matchAll(/^[ \t]*#{1,6}[ \t]+.*$/gm)) {
    found.push({ index: match.index!, text: lines[lineAt(masked, match.index!) - 1] });
  }
  tags.forEach((tag, i) => {
    if (tag.closing) return;
    if (tag.attributes.title) found.push({ index: tag.start, text: tag.attributes.title.value });
    if (tag.name === 'Title') {
      const close = tags.slice(i + 1).find((t) => t.name === 'Title' && t.closing);
      if (close) found.push({ index: tag.start, text: source.slice(tag.end, close.start).replace(/<[^>]*>/g, ' ') });
    }
  });
  return found.sort((a, b) => a.index - b.index);
}

/** Which required parts are absent, and which appear before the part listed ahead of them. */
export function checkOutline(outline: string[], source: string, masked: string, tags: Tag[]) {
  const found = headings(source, masked, tags).map((h) => ({ ...h, text: normalize(h.text) }));
  const missing: string[] = [];
  const unordered: string[] = [];
  let position = 0;
  for (const part of outline) {
    const wanted = normalize(part);
    let matches = found.filter((h) => h.text.includes(wanted)).map((h) => h.index);
    // A quiz part is satisfied by the quiz itself, heading or not.
    if (matches.length === 0 && /quiz|cuestionario/.test(wanted)) {
      matches = tags.filter((t) => t.name === 'Quiz' && !t.closing).map((t) => t.start);
    }
    if (matches.length === 0) {
      missing.push(part);
      continue;
    }
    const next = matches.find((index) => index >= position);
    if (next === undefined) unordered.push(part);
    else position = next;
  }
  return { missing, unordered };
}
