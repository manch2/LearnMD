import { readFile } from 'fs/promises';
import { basename, join, relative } from 'path';

/** Languages declared in the project's learnmd.config.ts, read as text (never executed). */
export async function projectLanguages(root: string): Promise<string[] | undefined> {
  let source: string;
  try {
    source = await readFile(join(root, 'learnmd.config.ts'), 'utf-8');
  } catch {
    return undefined;
  }
  const code = source.replace(/(?:\/\*[\s\S]*?\*\/)|(?:(?<!:)\/\/.*)/g, '');
  const list = /\bavailableLanguages\s*:\s*\[([^\]]*)\]/.exec(code)?.[1];
  const languages = [...(list ?? '').matchAll(/['"]([\w-]+)['"]/g)].map((match) => match[1]);
  if (languages.length) return languages;
  const fallback = /\bdefaultLanguage\s*:\s*['"]([\w-]+)['"]/.exec(code)?.[1];
  return fallback ? [fallback] : undefined;
}

/** How to call this CLI again, judging by how it was started. */
export function invocationCommand(script: string | undefined, cwd: string): string {
  if (!script) return 'learnmd';
  const path = script.replace(/\\/g, '/');
  if (basename(path) === 'learnmd' || path.includes('/node_modules/.bin/')) return 'learnmd';
  const local = relative(cwd, script).replace(/\\/g, '/');
  const inside = !local.startsWith('..') && !/^([A-Za-z]:|\/)/.test(local);
  // An installed package: on PATH when global, through npx when local to the project.
  if (path.includes('/node_modules/')) return inside ? 'npx learnmd' : 'learnmd';
  const shown = local.length < path.length ? local : path;
  return `node ${/\s/.test(shown) ? `"${shown}"` : shown}`;
}
