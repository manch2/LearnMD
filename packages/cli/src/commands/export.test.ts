import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { courseChoices, exportScormCourses, type ExportDependencies, type ScormPackager } from './export';
import { validateProject } from '../lib/validate';

let root = '';

const prose = 'Git records snapshots of a project so that changes can be reviewed and undone later. '.repeat(10);

async function course(id: string, lessons: Array<[slug: string, status: string, body?: string]>) {
  const dir = join(root, 'courses', id);
  await mkdir(join(dir, 'lessons'), { recursive: true });
  await writeFile(
    join(dir, 'learnmd.json'),
    JSON.stringify({
      title: { es: `Curso ${id}` },
      plan: { version: 1, lessons: lessons.map(([slug, status]) => ({ slug, title: slug, status })) },
    })
  );
  for (const [slug, , body] of lessons) {
    if (body !== undefined) await writeFile(join(dir, 'lessons', `${slug}.mdx`), `---\ntitle: T\n---\n\n${body}\n`);
  }
}

async function project() {
  root = await mkdtemp(join(tmpdir(), 'learnmd-export-'));
  await course('git', [['a', 'ready', prose], ['b', 'planned']]);
  await course('sql', [['a', 'ready', prose]]);
}

function mock() {
  const exportScorm = vi.fn<Parameters<ScormPackager['exportScorm']>, ReturnType<ScormPackager['exportScorm']>>(
    async (input) => ({
      packages: (input.combined ? [input.courseIds] : input.courseIds.map((id) => [id])).map((courseIds) => ({
        courseIds,
        file: input.outFile ?? join(input.outDir!, `${courseIds.join('-')}.zip`),
        files: ['imsmanifest.xml', 'index.html'],
        bytes: 2048,
        warnings: [],
      })),
    })
  );
  return { exportScorm, dependencies: { load: async () => ({ exportScorm }) } as ExportDependencies };
}

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('export scorm: selection', () => {
  it('exports only the named courses, one package each, into scorm/', async () => {
    await project();
    await course('extra', [['a', 'ready', prose]]);
    const { exportScorm, dependencies } = mock();
    const result = await exportScormCourses(root, ['sql', 'git', 'sql'], {}, dependencies);
    expect(exportScorm).toHaveBeenCalledWith({
      projectRoot: root,
      courseIds: ['sql', 'git'],
      combined: false,
      outDir: resolve(root, 'scorm'),
      version: '1.2',
    });
    expect(result.packages.map((p) => p.courseIds)).toEqual([['sql'], ['git']]);
    expect(result.packages[0]).toMatchObject({ bytes: 2048, fileCount: 2 });
    expect(result.notReady).toEqual({ git: ['b'] });
  });

  it('takes every course only with --all', async () => {
    await project();
    const { exportScorm, dependencies } = mock();
    await exportScormCourses(root, [], { all: true, combined: true, out: 'all.zip', title: 'All' }, dependencies);
    expect(exportScorm.mock.calls[0][0]).toMatchObject({
      courseIds: ['git', 'sql'],
      combined: true,
      outFile: resolve(root, 'all.zip'),
      title: 'All',
    });
    expect(exportScorm.mock.calls[0][0]).not.toHaveProperty('outDir');
    await expect(exportScormCourses(root, ['git'], { all: true }, dependencies)).rejects.toMatchObject({
      code: 'CONFLICTING_OPTIONS',
    });
  });

  it.each([
    ['with --json', { json: true }, true],
    ['with --non-interactive', { nonInteractive: true }, true],
    ['without a terminal', {}, false],
  ])('asks for a course %s and lists them', async (_, options, terminal) => {
    await project();
    const { exportScorm, dependencies } = mock();
    const pick = vi.fn();
    await expect(
      exportScormCourses(root, [], options, { ...dependencies, pick, isTerminal: () => terminal })
    ).rejects.toMatchObject({ code: 'COURSE_REQUIRED', message: expect.stringContaining('git, sql') });
    expect(pick).not.toHaveBeenCalled();
    expect(exportScorm).not.toHaveBeenCalled();
  });

  it('asks in a terminal and stops if nothing is chosen', async () => {
    await project();
    const { exportScorm, dependencies } = mock();
    const interactive = { ...dependencies, isTerminal: () => true };
    await exportScormCourses(root, [], {}, { ...interactive, pick: async () => ['sql'] });
    expect(exportScorm.mock.calls[0][0].courseIds).toEqual(['sql']);
    await expect(exportScormCourses(root, [], {}, { ...interactive, pick: async () => null })).rejects.toMatchObject({
      code: 'CANCELLED',
    });
  });

  it('describes each course for the list', async () => {
    await project();
    expect(await courseChoices(root)).toEqual([
      { id: 'git', title: 'Curso git', ready: 1, total: 2, status: 'in progress' },
      { id: 'sql', title: 'Curso sql', ready: 1, total: 1, status: 'complete' },
    ]);
  });
});

describe('export scorm: checks', () => {
  it('rejects --out and --title for several packages, unknown courses and versions', async () => {
    await project();
    const { exportScorm, dependencies } = mock();
    const attempt = (courses: string[], options: object) => exportScormCourses(root, courses, options, dependencies);
    await expect(attempt(['git', 'sql'], { out: 'a.zip' })).rejects.toMatchObject({ code: 'SINGLE_PACKAGE_ONLY' });
    await expect(attempt(['git', 'sql'], { title: 'T' })).rejects.toMatchObject({ code: 'SINGLE_PACKAGE_ONLY' });
    await expect(attempt(['git', 'nope'], {})).rejects.toMatchObject({ code: 'COURSE_NOT_FOUND' });
    await expect(attempt(['git'], { scormVersion: '3' })).rejects.toMatchObject({ code: 'INVALID_SCORM_VERSION' });
    expect(exportScorm).not.toHaveBeenCalled();
    await attempt(['git'], { out: 'a.zip' });
    expect(exportScorm).toHaveBeenCalledTimes(1);
  });

  it('stops on validation errors of the selected courses only, unless forced', async () => {
    await project();
    await course('bad', [['a', 'ready']]);
    const { exportScorm, dependencies } = mock();
    await expect(exportScormCourses(root, ['git', 'bad'], {}, dependencies)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ course: 'bad', code: 'MISSING_FILE' }] },
    });
    expect(exportScorm).not.toHaveBeenCalled();
    await exportScormCourses(root, ['git'], {}, dependencies);
    const forced = await exportScormCourses(root, ['bad'], { force: true }, dependencies);
    expect(forced.validation.errors).toBe(1);
  });

  it('says when the packager is older', async () => {
    await project();
    const load = async () => ({ exportScorm: async () => ({ file: 'x' }) }) as unknown as ScormPackager;
    await expect(exportScormCourses(root, ['git'], {}, { load })).rejects.toMatchObject({ code: 'SCORM_OUTDATED' });
  });
});

describe('validate several courses', () => {
  it('checks only those named', async () => {
    await project();
    await course('bad', [['a', 'ready']]);
    const some = await validateProject(root, {}, ['git', 'sql']);
    expect(some).toMatchObject({ ok: true });
    expect(some.courses.map((c) => c.course)).toEqual(['git', 'sql']);
    expect((await validateProject(root)).ok).toBe(false);
    await expect(validateProject(root, {}, ['nope'])).rejects.toMatchObject({ code: 'COURSE_NOT_FOUND' });
  });
});
