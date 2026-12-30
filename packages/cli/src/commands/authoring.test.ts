import Module from 'module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { applyPlan } from '../lib/plan';
import { completeLesson, lessonNotes, nextLesson } from '../lib/progress';
import { validateCourse } from '../lib/validate';
import { checkLinksStatus, externalLinks, type Fetcher } from '../lib/links';
import { invocationCommand, projectLanguages } from '../lib/project';
import { loadCompiler, maskCode } from '../lib/mdx';

let root = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'learnmd-authoring-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const apply = (input: Record<string, unknown>, overview = false) =>
  applyPlan(root, 'c', JSON.stringify(input), false, overview);
const write = (slug: string, body: string) =>
  writeFile(join(root, 'courses', 'c', 'lessons', `${slug}.mdx`), `---\ntitle: T\n---\n\n${body}\n`);
const saved = async () => JSON.parse(await readFile(join(root, 'courses', 'c', 'learnmd.json'), 'utf-8')).plan;
const check = async (body: string) => {
  await write('a', body);
  return validateCourse(root, 'c', { lesson: 'a' });
};

describe('done: terms and facts', () => {
  it('feeds the glossary, keeps agreed definitions, stores facts and echoes them', async () => {
    await apply({ glossary: { Commit: 'a snapshot' }, lessons: [{ slug: 'a' }, { slug: 'b' }] });
    await write('a', words(150));
    const done = await completeLesson(root, 'c', 'a', {
      summary: 'S.',
      terms: ['commit=a diff', 'branch=a pointer = movable', 'tag'],
      facts: ['The repo is called demo'],
    });
    expect(done.stored).toEqual({
      summary: 'S.',
      keyTerms: ['commit', 'branch', 'tag'],
      facts: ['The repo is called demo'],
      glossaryAdded: { branch: 'a pointer = movable' },
      decisions: [],
    });
    expect(done.warnings.map((w) => w.code)).toEqual(['GLOSSARY_CONFLICT']);
    const plan = await saved();
    expect(plan.glossary).toEqual({ Commit: 'a snapshot', branch: 'a pointer = movable' });
    expect(plan.lessons[0].facts).toEqual(['The repo is called demo']);

    // Re-applying the original plan must not erase what was recorded.
    await apply({ lessons: [{ slug: 'a', facts: [] }, { slug: 'b' }] });
    expect((await saved()).lessons[0].facts).toEqual(['The repo is called demo']);
    const next = await nextLesson(root, 'c');
    expect(next).toMatchObject({ previous: [{ slug: 'a', facts: ['The repo is called demo'] }] });
  });
});

describe('course settings', () => {
  it('stores and validates them', async () => {
    const settings = { languages: ['es'], lessonWords: { min: 50, max: 80 }, lessonOutline: ['Idea'] };
    await apply({ ...settings, lessons: [{ slug: 'a' }] });
    await apply({ lessons: [{ slug: 'a' }] });
    expect(await saved()).toMatchObject(settings);
    for (const bad of [{ languages: 'es' }, { lessonWords: { min: 9, max: 2 } }, { lessonOutline: [''] }]) {
      await expect(apply({ ...bad, lessons: [{ slug: 'a' }] })).rejects.toMatchObject({ code: 'INVALID_PLAN' });
    }
  });

  it('writes the authoring text from plan or project', async () => {
    await writeFile(join(root, 'learnmd.config.ts'), "export default { defaultLanguage: 'en', availableLanguages: ['en', 'es'] };");
    expect(await projectLanguages(root)).toEqual(['en', 'es']);
    await apply({ lessons: [{ slug: 'a' }] });
    const fromProject = (await nextLesson(root, 'c', { command: 'node x.js' })) as { authoring: string; whenDone: string };
    expect(fromProject.authoring).toContain('en, es');
    expect(fromProject.authoring).toContain('Plain Markdown is fine');
    expect(fromProject.authoring).toContain('write \\< \\{ or put it in `code`');
    expect(fromProject.whenDone).toMatch(/^node x\.js done c a --summary .*--fact /);

    await apply({ languages: ['pt'], lessonWords: { min: 200, max: 300 }, lessonOutline: ['Idea'], lessons: [{ slug: 'a' }] });
    const fromPlan = (await nextLesson(root, 'c')) as { authoring: string };
    expect(fromPlan.authoring).toContain('Write every text in: pt.');
    expect(fromPlan.authoring).toContain('200-300 words');
    expect(fromPlan.authoring).toContain('Idea');
    expect(fromPlan.authoring.length).toBeLessThan(1100);
  });

  it('guesses how the CLI was invoked', () => {
    expect(invocationCommand('/usr/bin/learnmd', '/p')).toBe('learnmd');
    expect(invocationCommand('/p/node_modules/@learnmd/cli/dist/index.js', '/p')).toBe('npx learnmd');
    expect(invocationCommand('/global/node_modules/@learnmd/cli/dist/index.js', '/p')).toBe('learnmd');
    expect(invocationCommand('/p/tools/dist/index.js', '/p')).toBe('node tools/dist/index.js');
  });
});

describe('MDX compiler', () => {
  it("uses the project's, found through @mdx-js/rollup", async () => {
    await writeFile(join(root, 'package.json'), '{}');
    const install = async (path: string, code: string) => {
      await mkdir(join(root, path), { recursive: true });
      await writeFile(join(root, path, 'package.json'), '{"type":"module","exports":"./index.js"}');
      await writeFile(join(root, path, 'index.js'), code);
    };
    await install('node_modules/@mdx-js/rollup', '');
    await install('node_modules/@mdx-js/rollup/node_modules/@mdx-js/mdx', 'export const compile = async () => "nested";');
    await install('node_modules/@mdx-js/mdx', 'export const compile = async () => "top";');
    expect(await (await loadCompiler(root))!('')).toBe('nested');
  });

  it('says how to enable it when missing', async () => {
    // pnpm sets NODE_PATH to its hoisted packages, where a compiler may be found
    const nodePath = process.env.NODE_PATH;
    const refresh = () => (Module as unknown as { _initPaths(): void })._initPaths();
    delete process.env.NODE_PATH;
    refresh();
    try {
      await apply({ lessons: [{ slug: 'a' }] });
      const report = await check(words(150));
      expect(report.mdxCheck).toBe('structural');
      expect(report.mdxHint).toContain('@mdx-js/rollup');
    } finally {
      if (nodePath !== undefined) process.env.NODE_PATH = nodePath;
      refresh();
    }
  });
});

describe('length and outline', () => {
  beforeEach(async () => {
    await apply({ lessonWords: { min: 100, max: 200 }, lessonOutline: ['Introducción', 'Para profundizar'], lessons: [{ slug: 'a' }] });
  });
  const outline = (text: string) => `## Introduccion\n\n${text}\n\n## Para profundizar\n`;

  it('counts prose only', async () => {
    const report = await check(
      outline(
        `${words(110)}\n\n\`\`\`\n${words(500)}\n\`\`\`\n\n- [A long source title here](https://x.dev/a)\n\n` +
          `<Quiz id="q" questions={[{ id: "1", question: "${words(300)}", options: [{ id: "a" }], correctAnswer: "a" }]} />`
      )
    );
    expect(report.words.a).toBe(113);
    expect(report.issues).toEqual([]);
  });

  it('counts translations once', async () => {
    const report = await check(outline(`<Paragraph>\n<en>${words(120)}</en>\n<es>${words(130)}</es>\n</Paragraph>`));
    expect(report.words.a).toBe(133);
  });

  it('warns outside the range and about parts', async () => {
    expect((await check(outline(words(50)))).issues.map((i) => i.code)).toEqual(['LESSON_TOO_SHORT']);
    expect((await check(outline(words(400)))).issues.map((i) => i.code)).toEqual(['LESSON_TOO_LONG']);
    expect((await check(`## Para profundizar\n\n${words(150)}\n\n## Introducción\n`)).issues).toMatchObject([
      { code: 'OUTLINE_OUT_OF_ORDER', severity: 'warning' },
    ]);
    expect((await check(`## Introducción\n\n${words(150)}`)).issues.map((i) => i.code)).toEqual(['OUTLINE_PART_MISSING']);
  });
});

describe('external links', () => {
  const fail = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
  const fetcher: Fetcher = async (url, init) => {
    if (url.includes('nohost')) throw fail('ENOTFOUND');
    if (url.includes('slow')) throw fail('ETIMEDOUT');
    const status = Number(/\/(\d{3})$/.exec(url)?.[1] ?? 200);
    // Simulates a server that rejects HEAD only.
    return { status: url.includes('headless') && init.method === 'HEAD' ? 404 : status };
  };

  it('finds addresses outside code', () => {
    const found = externalLinks(maskCode('[a](https://x.dev/A_(b)). `https://no.dev` <https://y.dev>'));
    expect(found.map((l) => l.url)).toEqual(['https://x.dev/A_(b)', 'https://y.dev']);
  });

  it('separates broken from blocked', async () => {
    await apply({ lessons: [{ slug: 'a' }] });
    const urls = ['ok', '404', '410', '401', '403', '429', '500', 'headless', 'slow'].map((p) => `https://x.dev/${p}`);
    await write('a', `${words(150)}\n\n${[...urls, 'https://nohost.dev'].join('\n')}`);
    const offline = await validateCourse(root, 'c', { lesson: 'a' });
    expect(offline.issues).toEqual([]);
    const report = await validateCourse(root, 'c', { lesson: 'a', checkLinks: true, fetcher });
    expect(report.errors).toBe(3);
    expect(report.warnings).toBe(5);
  });

  it('limits concurrency and requests each address once', async () => {
    let active = 0;
    let peak = 0;
    let calls = 0;
    const slow: Fetcher = async () => {
      calls++;
      peak = Math.max(peak, ++active);
      await new Promise((done) => setTimeout(done, 5));
      active--;
      return { status: 200 };
    };
    const urls = Array.from({ length: 20 }, (_, i) => `https://x.dev/${i % 10}`);
    await checkLinksStatus(urls, slow, { concurrency: 3 });
    expect([peak, calls]).toEqual([3, 10]);
  });
});

describe('next in a long course', () => {
  const lessons = Array.from({ length: 30 }, (_, i) => ({
    slug: `lesson-${i + 1}`,
    title: `Lesson number ${i + 1}`,
    status: i < 29 ? 'ready' : 'planned',
    summary: `First sentence of ${i + 1}. ${'More detail that later lessons rely on. '.repeat(8)}`,
    keyTerms: ['alpha', 'beta'],
    facts: ['The service is called demo', 'The limit is 10'],
    ...(i === 29 ? { dependsOn: ['lesson-2'] } : {}),
  }));

  it('shortens the oldest and keeps dependencies and latest lessons', async () => {
    await apply({ lessons });
    const full = (await nextLesson(root, 'c', { maxChars: 1_000_000 })) as any;
    expect(full.trimmed).toBeUndefined();
    const small = (await nextLesson(root, 'c')) as any;
    expect(JSON.stringify(small).length).toBeLessThanOrEqual(8000);
    process.stdout.write(
      `SIZE 30 lessons: ${JSON.stringify(full).length} unlimited, ${JSON.stringify(small).length} default, trimmed ${small.trimmed.shortened}+${small.trimmed.titleOnly}\n`
    );
    const by = (slug: string) => small.previous.find((l: any) => l.slug === slug);
    for (const slug of ['lesson-2', 'lesson-27', 'lesson-29']) expect(by(slug).facts).toHaveLength(2);
    expect(by('lesson-1').short).toBe(true);
    expect(small.trimmed.note).toContain('--lesson-context');
    expect((await lessonNotes(root, 'c', 'lesson-1')).notes.facts).toHaveLength(2);
  });
});

describe('overview', () => {
  it('is created only on request and reported when a finished course lacks it', async () => {
    await apply({ objective: 'Learn <x> {y} \\<z>', lessons: [{ slug: 'a', status: 'ready' }] });
    const path = join(root, 'courses', 'c', 'overview.mdx');
    await expect(readFile(path)).rejects.toThrow();
    expect(await nextLesson(root, 'c')).toMatchObject({ reason: 'complete', overview: expect.stringContaining('Missing') });
    expect((await apply({ lessons: [{ slug: 'a' }] }, true)).overviewCreated).toBe(true);
    expect(await readFile(path, 'utf-8')).toContain('Learn \\<x> \\{y} \\\\\\<z>');
    expect(await nextLesson(root, 'c')).not.toHaveProperty('overview');
    expect((await apply({ lessons: [{ slug: 'a' }] }, true)).overviewCreated).toBe(false);
  });
});
