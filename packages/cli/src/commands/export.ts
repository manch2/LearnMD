import chalk from 'chalk';
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { dirname, join, resolve } from 'path';
import { pathToFileURL } from 'url';
import { listCourses, requireCourse } from '../lib/course.js';
import { CliError } from '../lib/errors.js';
import { run, type JsonOption } from '../lib/output.js';

// Held in a variable: the plugin is optional and not a dependency of the CLI.
const SCORM_PACKAGER = '@learnmd/plugin-scorm/packager';
const VERSIONS = ['1.2', '2004'] as const;

export type ScormVersion = (typeof VERSIONS)[number];

export interface ScormPackager {
  exportScorm(options: {
    projectRoot: string;
    courseId: string;
    outFile: string;
    version: ScormVersion;
    title?: string;
    distDir?: string;
  }): Promise<{ file: string; warnings: string[] }>;
}

export interface ExportOptions extends JsonOption {
  out?: string;
  scormVersion?: string;
  title?: string;
  dist?: string;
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

export async function exportScormCourse(
  root: string,
  course: string | undefined,
  options: ExportOptions,
  load: (root: string) => Promise<ScormPackager> = loadPackager
) {
  const version = (options.scormVersion ?? '1.2') as ScormVersion;
  if (!VERSIONS.includes(version)) {
    throw new CliError('INVALID_SCORM_VERSION', `SCORM version must be one of: ${VERSIONS.join(', ')}`);
  }
  let courseId = course;
  if (!courseId) {
    const courses = await listCourses(root);
    if (courses.length !== 1) {
      throw new CliError('COURSE_REQUIRED', `Name the course to export: ${courses.join(', ') || '(no courses found)'}`);
    }
    courseId = courses[0];
  }
  await requireCourse(root, courseId);
  const outFile = resolve(root, options.out ?? `${courseId}-scorm-${version}.zip`);
  const packager = await load(root);
  const distDir = options.dist ? resolve(root, options.dist) : undefined;
  const result = await packager.exportScorm({
    projectRoot: root,
    courseId,
    outFile,
    version,
    title: options.title,
    distDir,
  });
  // The packager may rename the file, so report the one it wrote.
  return { course: courseId, version, outFile: result.file, warnings: result.warnings };
}

export async function exportScormCommand(course: string | undefined, options: ExportOptions) {
  await run(
    options,
    () => exportScormCourse(process.cwd(), course, options),
    (result) => {
      result.warnings.forEach((warning) => console.log(chalk.yellow(`  ${warning}`)));
      console.log(chalk.green(`SCORM ${result.version} package: ${result.outFile}`));
    }
  );
}
