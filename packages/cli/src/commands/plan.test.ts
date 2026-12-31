import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { addLessonCommand } from './add';
import { syncCommand } from './sync';
import { applyPlan } from '../lib/plan';
import { completeLesson, nextLesson, projectStatus, startLesson } from '../lib/progress';
import { validateCourse } from '../lib/validate';
import { parseLiteral } from '../lib/mdx';

let root = '';

const plan = {
  objective: 'Learn Git',
  decisions: ['Use the command line'],
  lessons: [
    { slug: 'what-is-git', title: 'What is Git' },
    { slug: 'commits', title: 'Commits', dependsOn: ['what-is-git'] },
    { slug: 'branches', title: 'Branches', dependsOn: ['commits'] },
  ],
};

const prose = 'Git records snapshots of a project so that changes can be reviewed and undone later. '.repeat(10);
const lesson = (body = '') => `---\ntitle: Lesson\n---\n\n${prose}\n\n${body}`;

const config = async () => JSON.parse(await readFile(join(root, 'courses', 'git', 'learnmd.json'), 'utf-8'));
const write = (slug: string, content: string) =>
  writeFile(join(root, 'courses', 'git', 'lessons', `${slug}.mdx`), content);
const apply = (input: unknown, force = false) => applyPlan(root, 'git', JSON.stringify(input), force);
const codes = async (content: string) => {
  await write('what-is-git', content);
  return (await validateCourse(root, 'git', { lesson: 'what-is-git' })).issues.map((issue) => issue.code);
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'learnmd-plan-'));
  vi.spyOn(process, 'cwd').mockReturnValue(root);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe('plan', () => {
  it('creates the course without lesson files', async () => {
    const result = await apply(plan);
    expect(result.created).toBe(true);
    const saved = await config();
    expect(saved.plan.lessons.map((l: any) => l.status)).toEqual(['planned', 'planned', 'planned']);
    expect(saved.lessons).toEqual([]);
    expect((await projectStatus(root))[0]).toMatchObject({ total: 3, ready: 0, missingFiles: [] });
  });

  it('does not downgrade written lessons unless forced', async () => {
    await apply(plan);
    await write('what-is-git', lesson());
    await completeLesson(root, 'git', 'what-is-git', { summary: 'Basics' });

    await apply({ lessons: [{ slug: 'what-is-git', status: 'planned', summary: '' }, { slug: 'remotes' }] });
    let saved = await config();
    expect(saved.plan.lessons[0]).toMatchObject({ status: 'ready', summary: 'Basics', title: 'What is Git' });
    expect(saved.plan.lessons.map((l: any) => l.slug)).toEqual(['what-is-git', 'commits', 'branches', 'remotes']);

    await apply({ lessons: [{ slug: 'what-is-git' }] }, true);
    saved = await config();
    expect(saved.plan.lessons[0].status).toBe('planned');
    expect(saved.plan.lessons[0].summary).toBeUndefined();
  });

  it.each([
    ['DUPLICATE_SLUG', [{ slug: 'a' }, { slug: 'a' }]],
    ['INVALID_SLUG', [{ slug: 'Not Kebab' }]],
    ['UNKNOWN_DEPENDENCY', [{ slug: 'a', dependsOn: ['ghost'] }]],
    ['DEPENDENCY_CYCLE', [{ slug: 'a', dependsOn: ['b'] }, { slug: 'b', dependsOn: ['a'] }]],
  ])('rejects %s', async (code, lessons) => {
    await expect(apply({ lessons })).rejects.toMatchObject({ code });
  });
});

describe('next, start and done', () => {
  it('walks the plan and records what was taught', async () => {
    await apply(plan);
    const first = await nextLesson(root, 'git');
    expect(first).toMatchObject({ file: 'courses/git/lessons/what-is-git.mdx', fileExists: false });

    await startLesson(root, 'git', 'what-is-git');
    await expect(completeLesson(root, 'git', 'what-is-git', { summary: 'x' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await write('what-is-git', lesson());
    const done = await completeLesson(root, 'git', 'what-is-git', {
      summary: 'Snapshots',
      terms: ['snapshot'],
      decisions: ['Say commit'],
    });
    expect(done.lesson).toMatchObject({ status: 'ready', keyTerms: ['snapshot'] });
    const saved = await config();
    expect(saved.lessons).toEqual(['what-is-git']);
    expect(saved.plan.decisions).toContain('Say commit');
    expect(await nextLesson(root, 'git')).toMatchObject({ lesson: { slug: 'commits' } });
  });

  it('reports when nothing is left', async () => {
    await apply({ lessons: [{ slug: 'only', status: 'ready' }] });
    expect(await nextLesson(root, 'git')).toMatchObject({ lesson: null, reason: 'complete' });
  });
});

describe('validate', () => {
  beforeEach(async () => {
    await apply(plan);
  });

  it('skips planned lessons unless named', async () => {
    expect(await validateCourse(root, 'git')).toMatchObject({ ok: true, checked: [], issues: [] });
    const named = await validateCourse(root, 'git', { lesson: 'commits' });
    expect(named.issues.map((i) => i.code)).toEqual(['MISSING_FILE']);
  });

  it('accepts a valid lesson and ignores examples inside code', async () => {
    const body = [
      '```mdx',
      '<Callout>unclosed example [x](/courses/nope/nope)',
      '```',
      '<Callout type="info" title="Tip">Use `<br>` {/* <x> */}</Callout>',
      '<Quiz id="q" questions={[{ id: "q1", question: { en: "What\'s `x`?" }, options: [{ id: "a", label: "A" }], correctAnswer: "a" }]} />',
    ].join('\n');
    expect(await codes(lesson(body))).toEqual([]);
  });

  it('reports the scaffold written by add lesson', async () => {
    await addLessonCommand('What is Git', { course: 'git', nonInteractive: true });
    const report = await validateCourse(root, 'git', { lesson: 'what-is-git' });
    expect(report.issues.map((i) => i.code)).toContain('PLACEHOLDER_TEXT');
    expect((await config()).plan.lessons[0].status).toBe('draft');
  });

  it('reports frontmatter, syntax, quiz, link and length problems', async () => {
    expect(await codes('---\ndescription: x\n---\n' + prose)).toEqual(['MISSING_TITLE']);
    expect(await codes('---\ntitle: "open\n---\n' + prose)).toContain('INVALID_FRONTMATTER');
    expect(await codes('---\ntitle: T\n---\nShort.')).toEqual(['LESSON_TOO_SHORT']);
    expect(await codes(lesson('<Callout type="info">never closed'))).toContain('MDX_SYNTAX');
    expect(await codes(lesson('<Quiz id="q" />'))).toEqual(['QUIZ_NO_QUESTIONS']);
    expect(
      await codes(
        lesson(`<Quiz id="q" questions={[
  { id: 'q1', options: [{ id: 'a' }], correctAnswer: 'b' },
  { id: 'q1', options: [{ id: 'a' }], correctAnswer: 'a' },
]} />`)
      )
    ).toEqual(['QUIZ_INVALID_ANSWER', 'QUIZ_DUPLICATE_QUESTION_ID']);
    expect(await codes(lesson('[a](./ghost) [b](/courses/git/commits) [c](https://x.dev)'))).toEqual([
      'BROKEN_LESSON_LINK',
      'UNWRITTEN_LESSON_LINK',
    ]);
  });

  it('gives the line of a problem', async () => {
    await write('what-is-git', '---\ntitle: T\n---\n\n[a](./ghost)\n\n' + prose);
    const report = await validateCourse(root, 'git', { lesson: 'what-is-git' });
    expect(report.issues[0]).toMatchObject({ line: 5, severity: 'error' });
  });
});

describe('sync', () => {
  it('keeps planned order and the plan', async () => {
    await apply(plan);
    for (const slug of ['extra', 'commits', 'what-is-git']) await write(slug, lesson());
    await syncCommand('git', { nonInteractive: true });
    const saved = await config();
    expect(saved.lessons).toEqual(['what-is-git', 'commits', 'extra']);
    expect(saved.plan.lessons).toHaveLength(3);
  });

  it('keeps the previous order without a plan', async () => {
    const dir = join(root, 'courses', 'git');
    await mkdir(join(dir, 'lessons'), { recursive: true });
    await writeFile(join(dir, 'learnmd.json'), JSON.stringify({ lessons: ['zeta', 'gone', 'alpha'] }));
    for (const slug of ['alpha', 'beta', 'zeta']) await write(slug, lesson());
    await syncCommand('git', { nonInteractive: true });
    expect((await config()).lessons).toEqual(['zeta', 'alpha', 'beta']);
  });
});

describe('parseLiteral', () => {
  it('reads literals and refuses code', () => {
    expect(parseLiteral("[{ a: 'x', 'b': [1, true,], /* c */ }]")?.value).toEqual([{ a: 'x', b: [1, true] }]);
    expect(parseLiteral('questions.map(q => q)')).toBeNull();
  });
});
