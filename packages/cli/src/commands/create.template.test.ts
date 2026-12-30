import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createCommand } from './create';
import { validateProject } from '../lib/validate';
import { nextLesson } from '../lib/progress';

let root = '';

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  if (root) await rm(root, { recursive: true, force: true });
});

async function scaffold(language: string) {
  root = await mkdtemp(join(tmpdir(), 'learnmd-template-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const project = join(root, 'site');
  await createCommand(project, { language, nonInteractive: true });
  return project;
}

const read = (project: string, path: string) => readFile(join(project, path), 'utf-8');

describe.each([
  ['es', 'tu-primera-leccion', 'Curso de ejemplo'],
  ['en', 'your-first-lesson', 'Sample course'],
])('new project in %s', (language, planned, courseTitle) => {
  it('is written in one language and passes validation', async () => {
    const project = await scaffold(language);
    const config = await read(project, 'learnmd.config.ts');
    expect(config).toContain(`defaultLanguage: '${language}'`);
    expect(config).toContain(`availableLanguages: ['${language}']`);
    expect(await read(project, 'index.html')).toContain(`<html lang="${language}">`);
    expect(await read(project, 'courses/demo-course/learnmd.json')).toContain(courseTitle);

    const report = await validateProject(project);
    expect(report.courses[0].issues).toEqual([]);
    expect(await nextLesson(project, 'demo-course')).toMatchObject({ lesson: { slug: planned } });
  });

  it('has a short agent guide, the needed packages and a complete App', async () => {
    const project = await scaffold(language);
    const guide = await read(project, 'AGENTS.md');
    expect(guide.trimEnd().split('\n').length).toBeLessThan(30);
    for (const step of ['plan', 'next', 'validate', 'done']) expect(guide).toContain(`learnmd ${step}`);

    const pkg = JSON.parse(await read(project, 'package.json'));
    expect(pkg.name).toBe('site');
    expect(Object.keys(pkg.scripts)).toEqual(['dev', 'build', 'validate']);
    expect(pkg.devDependencies).toHaveProperty('@learnmd/cli');
    expect(JSON.stringify(pkg)).not.toMatch(/@learnmd\/(plugin|contract)|connect|scorm/);

    const app = await read(project, 'src/App.tsx');
    expect(app).toContain('overviews={overviews}');
    expect(app).toContain('<ProfileViewer courses={allLessons} coursesConfig={coursesConfig} />');
  });
});

describe('unsupported language', () => {
  it('stops before writing anything', async () => {
    const project = await scaffold('fr');
    expect(process.exitCode).toBe(1);
    expect(existsSync(project)).toBe(false);
  });
});
