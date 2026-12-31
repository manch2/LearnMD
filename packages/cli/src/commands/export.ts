import { isCancel, multiselect } from '@clack/prompts';
import chalk from 'chalk';
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { dirname, join, resolve } from 'path';
import { pathToFileURL } from 'url';
import { normalizePlan, summarizePlan } from '@learnmd/core';
import { listCourses, listLessonSlugs, readCourseConfig, requireCourse, type CourseConfig } from '../lib/course.js';
import { CliError } from '../lib/errors.js';
import { run, type JsonOption } from '../lib/output.js';
import { validateCourse, type Issue } from '../lib/validate.js';

// Held in a variable: the plugin is optional and not a dependency of the CLI.
const SCORM_PACKAGER = '@learnmd/plugin-scorm/packager';
const VERSIONS = ['1.2', '2004'] as const;
const DEFAULT_OUT_DIR = 'scorm';

export type ScormVersion = (typeof VERSIONS)[number];

export interface ScormPackage {
  courseIds: string[];
  file: string;
  /** Paths inside the package. */
  files: string[];
  bytes: number;
  warnings: string[];
}

export interface ScormPackager {
  exportScorm(options: {
    projectRoot: string;
    courseIds: string[];
    combined?: boolean;
    outDir?: string;
    outFile?: string;
    version: ScormVersion;
    title?: string;
    distDir?: string;
  }): Promise<{ packages: ScormPackage[] }>;
}

export interface ExportOptions extends JsonOption {
  all?: boolean;
  combined?: boolean;
  out?: string;
  outDir?: string;
  force?: boolean;
  nonInteractive?: boolean;
  scormVersion?: string;
  title?: string;
  dist?: string;
}

export interface CourseChoice {
  id: string;
  title: string;
  ready: number;
  total: number;
  status: 'complete' | 'in progress' | 'no plan';
}

export interface ExportDependencies {
  load?: (root: string) => Promise<ScormPackager>;
  /** Whether a person is there to answer a prompt. */
  isTerminal?: () => boolean;
  /** Ask which courses to export; null when cancelled. */
  pick?: (courses: CourseChoice[]) => Promise<string[] | null>;
}

/**
 * The plugin belongs to the project, not to the CLI. Its exports are ESM only,
 * which `require.resolve` cannot follow, so its package.json is read directly.
 */
async function findInProject(root: string): Promise<string | null> {
  for (let dir = root; ; dir = dirname(dir)) {
    const base = join(dir, 'node_modules', '@learnmd', 'plugin-scorm');
    if (existsSync(join(base, 'package.json'))) {
      const manifest = JSON.parse(await readFile(join(base, 'package.json'), 'utf-8'));
      const entry = manifest.exports?.['./packager']?.import;
      return entry ? pathToFileURL(join(base, entry)).href : null;
    }
    if (dirname(dir) === dir) return null;
  }
}

async function loadPackager(root: string): Promise<ScormPackager> {
  try {
    const specifier = (await findInProject(root)) ?? SCORM_PACKAGER;
    return (await import(/* @vite-ignore */ specifier)) as ScormPackager;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    if (failure.code === 'ERR_MODULE_NOT_FOUND' && failure.message.includes('plugin-scorm')) {
      throw new CliError('SCORM_NOT_INSTALLED', 'SCORM export needs @learnmd/plugin-scorm. Install it in this project and try again.');
    }
    throw error;
  }
}

function titleOf(config: CourseConfig, id: string): string {
  const title = config.title;
  if (typeof title === 'string') return title || id;
  const first = Object.values((title ?? {}) as Record<string, unknown>)[0];
  return typeof first === 'string' && first ? first : id;
}

export async function courseChoices(root: string): Promise<CourseChoice[]> {
  const choices: CourseChoice[] = [];
  for (const id of await listCourses(root)) {
    // A broken learnmd.json still shows up; exporting it reports the problem.
    const config = await readCourseConfig(root, id).catch(() => ({}) as CourseConfig);
    if (!config) continue;
    const plan = normalizePlan(config.plan);
    const summary = plan && summarizePlan(plan);
    const files = summary ? 0 : (await listLessonSlugs(root, id)).length;
    choices.push({
      id,
      title: titleOf(config, id),
      ready: summary ? summary.ready : files,
      total: summary ? summary.total : files,
      status: !summary ? 'no plan' : summary.ready === summary.total ? 'complete' : 'in progress',
    });
  }
  return choices;
}

async function promptForCourses(courses: CourseChoice[]): Promise<string[] | null> {
  const answer = await multiselect({
    message: 'Which courses do you want to export? (space selects, enter confirms)',
    options: courses.map((course) => ({
      value: course.id,
      label: course.title,
      hint: `${course.id}, ${course.ready}/${course.total} ready, ${course.status}`,
    })),
    required: true,
  });
  return isCancel(answer) ? null : (answer as string[]);
}

/** Nothing is ever exported that was not named, chosen or asked for with `--all`. */
async function selectCourses(
  root: string,
  courses: string[],
  options: ExportOptions,
  dependencies: ExportDependencies
): Promise<string[]> {
  if (courses.length && options.all) {
    throw new CliError('CONFLICTING_OPTIONS', 'Name the courses or pass --all, not both');
  }
  if (courses.length) {
    for (const course of courses) await requireCourse(root, course);
    return [...new Set(courses)];
  }
  const available = await courseChoices(root);
  if (available.length === 0) throw new CliError('COURSE_NOT_FOUND', 'No courses found in courses/');
  if (options.all) return available.map((course) => course.id);

  const terminal = dependencies.isTerminal ?? (() => !!process.stdin.isTTY && !!process.stdout.isTTY);
  if (options.json || options.nonInteractive || !terminal()) {
    throw new CliError(
      'COURSE_REQUIRED',
      `Name the courses to export, or pass --all. Available: ${available.map((c) => c.id).join(', ')}`,
      { courses: available }
    );
  }
  const chosen = await (dependencies.pick ?? promptForCourses)(available);
  if (!chosen?.length) throw new CliError('CANCELLED', 'Nothing was exported');
  return chosen;
}

/** Errors stop the export before the slow build, unless forced. */
async function checkCourses(root: string, courses: string[], force?: boolean) {
  const issues: Array<Issue & { course: string }> = [];
  const notReady: Record<string, string[]> = {};
  for (const course of courses) {
    const report = await validateCourse(root, course);
    issues.push(...report.issues.map((issue) => ({ course, ...issue })));
    const plan = normalizePlan((await requireCourse(root, course)).plan);
    const pending = plan?.lessons.filter((l) => l.status !== 'ready').map((l) => l.slug) ?? [];
    if (pending.length) notReady[course] = pending;
  }
  const errors = issues.filter((issue) => issue.severity === 'error');
  if (errors.length && !force) {
    throw new CliError(
      'VALIDATION_FAILED',
      `${errors.length} validation error(s); nothing was exported. Fix them or pass --force`,
      { issues: errors }
    );
  }
  return { notReady, validation: { errors: errors.length, warnings: issues.length - errors.length } };
}

export async function exportScormCourses(
  root: string,
  courses: string[],
  options: ExportOptions,
  dependencies: ExportDependencies = {}
) {
  const version = (options.scormVersion ?? '1.2') as ScormVersion;
  if (!VERSIONS.includes(version)) {
    throw new CliError('INVALID_SCORM_VERSION', `SCORM version must be one of: ${VERSIONS.join(', ')}`);
  }
  if (options.out && options.outDir) {
    throw new CliError('CONFLICTING_OPTIONS', 'Pass --out or --out-dir, not both');
  }
  const courseIds = await selectCourses(root, courses, options, dependencies);
  const single = courseIds.length === 1 || !!options.combined;
  for (const [flag, value] of [['--out', options.out], ['--title', options.title]] as const) {
    if (value && !single) {
      throw new CliError('SINGLE_PACKAGE_ONLY', `${flag} needs one course, or --combined to make a single package`);
    }
  }
  if (options.dist && courseIds.length > 1) {
    throw new CliError('SINGLE_COURSE_ONLY', '--dist is a build of one course: export one course at a time');
  }
  const checks = await checkCourses(root, courseIds, options.force);

  const packager = await (dependencies.load ?? loadPackager)(root);
  const target = options.out
    ? { outFile: resolve(root, options.out) }
    : { outDir: resolve(root, options.outDir ?? DEFAULT_OUT_DIR) };
  const result = await packager.exportScorm({
    projectRoot: root,
    courseIds,
    combined: !!options.combined,
    ...target,
    version,
    title: options.title,
    distDir: options.dist ? resolve(root, options.dist) : undefined,
  });
  if (!Array.isArray(result?.packages)) {
    throw new CliError('SCORM_OUTDATED', 'The installed @learnmd/plugin-scorm is older than this CLI. Update it.');
  }
  return {
    version,
    // The list of files inside each zip is long and rarely useful.
    packages: result.packages.map(({ files, warnings, ...rest }) => ({
      ...rest,
      fileCount: files.length,
      // A combined package repeats site-wide warnings once per course.
      warnings: [...new Set(warnings)],
    })),
    ...checks,
  };
}

const size = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export async function exportScormCommand(courses: string[], options: ExportOptions) {
  await run(
    options,
    () => exportScormCourses(process.cwd(), courses, options),
    (result) => {
      for (const [course, lessons] of Object.entries(result.notReady)) {
        console.log(chalk.yellow(`${course}: ${lessons.length} lesson(s) not ready: ${lessons.join(', ')}`));
      }
      const { errors, warnings } = result.validation;
      if (errors || warnings) {
        console.log(chalk.yellow(`Validation: ${errors} error(s), ${warnings} warning(s). Details: learnmd validate`));
      }
      for (const pack of result.packages) {
        console.log(chalk.green(`${pack.file}  ${size(pack.bytes)}  [${pack.courseIds.join(', ')}]`));
        pack.warnings.forEach((warning) => console.log(chalk.yellow(`  ${warning}`)));
      }
    }
  );
}

