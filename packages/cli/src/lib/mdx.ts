import { createRequire } from 'module';
import { join } from 'path';
import { pathToFileURL } from 'url';

/** Small, non-executing readers for MDX: enough to check a lesson without rendering it. */

export interface SourceProblem {
  index: number;
  message: string;
}

export interface Attribute {
  value: string;
  /** Offset of the value in the source. */
  start: number;
  expression: boolean;
}

export interface Tag {
  name: string;
  start: number;
  end: number;
  closing: boolean;
  selfClosing: boolean;
  attributes: Record<string, Attribute>;
}

const blank = (text: string) => text.replace(/[^\n]/g, ' ');

export function lineAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) if (source[i] === '\n') line++;
  return line;
}

/** Blank out code and comments, keeping every offset and line number. */
export function maskCode(source: string): string {
  let fence: string | null = null;
  const lines = source.split('\n').map((line) => {
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && marker[2].trim() === '') fence = null;
      return blank(line);
    }
    if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1];
      return blank(line);
    }
    return line.replace(/(?<!`)(`+)(?!`)(?:(?!\1).)+?\1(?!`)/g, blank);
  });
  return lines.join('\n').replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, blank);
}

function skipString(source: string, index: number): number {
  const quote = source[index];
  for (let i = index + 1; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === quote) return i;
  }
  return -1;
}

/** Index of the brace closing the one at `open`, or -1. */
function matchBrace(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const char = source[i];
    if (char === '"' || char === "'" || char === '`') {
      i = skipString(source, i);
      if (i === -1) return -1;
    } else if (char === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) return -1;
      i = end + 1;
    } else if (char === '/' && source[i + 1] === '/' && source[i - 1] !== ':') {
      const end = source.indexOf('\n', i);
      if (end === -1) return -1;
      i = end;
    } else if (char === '{') {
      depth++;
    } else if (char === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function readTag(source: string, start: number): Tag | SourceProblem {
  const head = /^<(\/?)([A-Za-z][\w.-]*)?/.exec(source.slice(start, start + 200))!;
  const name = head[2] ?? '';
  const tag: Tag = { name, start, end: start, closing: head[1] === '/', selfClosing: false, attributes: {} };
  const broken = { index: start, message: `Tag <${head[1]}${name}> is not closed with ">"` };
  let i = start + head[0].length;
  while (i < source.length) {
    const char = source[i];
    if (char === '>') {
      tag.end = i + 1;
      return tag;
    }
    if (char === '/' && source[i + 1] === '>') {
      tag.selfClosing = true;
      tag.end = i + 2;
      return tag;
    }
    if (char === '{') {
      const close = matchBrace(source, i);
      if (close === -1) return { index: i, message: `Unbalanced "{" in <${name}>` };
      i = close + 1;
      continue;
    }
    const attribute = /^[A-Za-z_:][\w:.-]*/.exec(source.slice(i, i + 200));
    if (attribute) {
      i += attribute[0].length;
      const assign = /^\s*=\s*/.exec(source.slice(i, i + 50));
      if (!assign) {
        tag.attributes[attribute[0]] = { value: 'true', start: i, expression: true };
        continue;
      }
      i += assign[0].length;
      const opener = source[i];
      const close = opener === '{' ? matchBrace(source, i) : opener === '"' || opener === "'" ? source.indexOf(opener, i + 1) : -1;
      if (close === -1) return { index: i, message: `Unterminated value for "${attribute[0]}" in <${name}>` };
      tag.attributes[attribute[0]] = { value: source.slice(i + 1, close), start: i + 1, expression: opener === '{' };
      i = close + 1;
      continue;
    }
    if (!/\s/.test(char)) return broken;
    i++;
  }
  return broken;
}

/** Find JSX tags in masked source and report the ones that do not pair up. */
export function scanTags(masked: string): { tags: Tag[]; problems: SourceProblem[] } {
  const tags: Tag[] = [];
  const problems: SourceProblem[] = [];
  const stack: Tag[] = [];
  const opener = /<(?=[A-Za-z/>])/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(masked))) {
    const start = match.index;
    if (masked[start - 1] === '\\' || /^<[A-Za-z][\w+.-]*:\/\//.test(masked.slice(start, start + 60))) continue;
    const tag = readTag(masked, start);
    if ('message' in tag) {
      problems.push(tag);
      break;
    }
    opener.lastIndex = tag.end;
    tags.push(tag);
    if (tag.selfClosing) continue;
    if (!tag.closing) {
      stack.push(tag);
    } else if (stack[stack.length - 1]?.name === tag.name) {
      stack.pop();
    } else {
      const open = stack[stack.length - 1];
      problems.push({
        index: start,
        message: open ? `</${tag.name}> found while <${open.name}> is still open` : `</${tag.name}> has no opening tag`,
      });
      return { tags, problems };
    }
  }
  if (problems.length === 0) {
    for (const open of stack) problems.push({ index: open.start, message: `<${open.name}> is never closed` });
  }
  return { tags, problems };
}

/** Parse a literal JavaScript value (no evaluation). Returns object offsets for error lines. */
export function parseLiteral(source: string): { value: unknown; offsets: Map<object, number> } | null {
  const offsets = new Map<object, number>();
  let i = 0;
  const fail = () => {
    throw new Error('not a literal');
  };
  const space = () => {
    const skipped = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*/.exec(source.slice(i))![0];
    i += skipped.length;
  };
  const string = (): string => {
    const quote = source[i];
    const end = skipString(source, i);
    if (end === -1) fail();
    const body = source.slice(i + 1, end);
    if (quote === '`' && body.includes('${')) fail();
    i = end + 1;
    return body.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
  };
  const value = (): unknown => {
    space();
    const char = source[i];
    if (char === '"' || char === "'" || char === '`') return string();
    if (char === '{' || char === '[') {
      const isArray = char === '[';
      const result: any = isArray ? [] : {};
      offsets.set(result, i);
      i++;
      for (;;) {
        space();
        if (source[i] === (isArray ? ']' : '}')) {
          i++;
          return result;
        }
        if (isArray) {
          result.push(value());
        } else {
          let key: string;
          if (source[i] === '"' || source[i] === "'") key = string();
          else {
            const name = /^[\w$]+/.exec(source.slice(i));
            if (!name) fail();
            key = name![0];
            i += key.length;
          }
          space();
          if (source[i] !== ':') fail();
          i++;
          result[key] = value();
        }
        space();
        if (source[i] === ',') i++;
        else if (source[i] !== (isArray ? ']' : '}')) fail();
      }
    }
    const word = /^(true|false|null|undefined|-?\d+(?:\.\d+)?)(?![\w$])/.exec(source.slice(i));
    if (!word) fail();
    i += word![0].length;
    return word![0] === 'undefined' ? undefined : JSON.parse(word![0]);
  };
  try {
    const result = value();
    space();
    return i === source.length ? { value: result, offsets } : null;
  } catch {
    return null;
  }
}

export type MdxCompiler = (source: string) => Promise<unknown>;

/**
 * Use the real MDX compiler when it can be resolved: the project's own (through
 * `@mdx-js/rollup`, the one that builds the site) first. Never a new dependency.
 */
export async function loadCompiler(root: string): Promise<MdxCompiler | null> {
  const resolve = (from: string, id: string) => {
    try {
      return createRequire(from).resolve(id);
    } catch {
      return null;
    }
  };
  const project = join(root, 'package.json');
  const rollup = resolve(project, '@mdx-js/rollup');
  const path =
    (rollup ? resolve(rollup, '@mdx-js/mdx') : null) ??
    resolve(project, '@mdx-js/mdx') ??
    resolve(import.meta.url, '@mdx-js/mdx');
  if (!path) return null;
  try {
    const specifier = pathToFileURL(path).href;
    const mdx = (await import(/* @vite-ignore */ specifier)) as { compile?: MdxCompiler };
    return mdx.compile ?? null;
  } catch {
    return null;
  }
}
