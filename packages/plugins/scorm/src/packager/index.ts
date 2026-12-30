/** Builds chosen courses of a LearnMD project into SCORM packages. Node only. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { ScormVersion } from '../api.js';
import { findLeaks, fragments, unescapeText, type Source } from './leaks.js';
import { createManifest, escapeXml, type ManifestSco } from './manifest.js';
import { createWorkspace, listFiles, readText, sitePages } from './workspace.js';
import { createZip, type ZipEntry } from './zip.js';

export interface ExportScormOptions {
  projectRoot: string;
  /** Courses to export. Nothing else of the project's content is included. */
  courseIds?: string[];
  /** One course; the same as `courseIds: [courseId]`. */
  courseId?: string;
  /** One package with one SCO per course, instead of one package per course. */
  combined?: boolean;
  /** Folder for the packages. Defaults to the project folder. */
  outDir?: string;
  /** Name of the package, when there is only one. */
  outFile?: string;
  version: ScormVersion;
  /** Title of the package, when there is only one. */
  title?: string;
  /** An existing build of one course (relative base, hash router). Nothing is built then. */
  distDir?: string;
}

export interface ScormPackage {
  courseIds: string[];
  file: string;
  /** Paths inside the package. */
  files: string[];
  bytes: number;
  warnings: string[];
}

export type ExportScormResult = { packages: ScormPackage[] } & Partial<ScormPackage>;

/** A course folder with all its text files. */
interface CourseFiles {
  id: string;
  sources: Source[];
}

interface Course extends CourseFiles {
  title: string;
  warnings: string[];
}

const LAUNCH = 'scorm-launch.html';
const MANIFEST = 'imsmanifest.xml';
const TEXT_FILE = /\.(?:js|mjs|cjs|html|css|json|svg|txt|md|mdx|xml|map|vtt|csv)$/i;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|json|mdx?|css|html|svg)$/i;

function courseTitle(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  if (!value || typeof value !== 'object') return undefined;
  const titles = value as Record<string, unknown>;
  const title = titles.en ?? Object.values(titles)[0];
  return typeof title === 'string' && title ? title : undefined;
}

/** The first candidate still there once XML-invalid characters are removed. */
const firstTitle = (...candidates: Array<string | undefined>) =>
  candidates.find((value) => value && escapeXml(value).trim())!;

async function readSources(root: string, files: string[], prefix = ''): Promise<Source[]> {
  return Promise.all(
    files.map(async (file) => ({ name: prefix + file, text: await readFile(join(root, file), 'utf8') }))
  );
}

async function readCourseFiles(projectRoot: string, id: string): Promise<CourseFiles> {
  const dir = join(projectRoot, 'courses', id);
  const files = (await listFiles(dir)).filter((file) => TEXT_FILE.test(file));
  return { id, sources: await readSources(dir, files, `courses/${id}/`) };
}

async function readCourse(projectRoot: string, id: string): Promise<Course> {
  const dir = join(projectRoot, 'courses', id);
  const configPath = join(dir, 'learnmd.json');
  if (!existsSync(configPath)) throw new Error(`Course not found: ${configPath}`);
  const config = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, '')) as {
    title?: unknown;
    plan?: { lessons?: Array<{ slug?: string; status?: string }> };
  };
  const warnings: string[] = [];
  const unready = (config.plan?.lessons ?? []).filter((lesson) => lesson.status !== 'ready');
  if (unready.length) {
    warnings.push(
      `The plan of ${id} has ${unready.length} lesson(s) that are not ready: ${unready.map((l) => l.slug).join(', ')}`
    );
  }
  return { ...(await readCourseFiles(projectRoot, id)), title: firstTitle(courseTitle(config.title), id), warnings };
}

/** Code and settings every build of the site shares. */
async function sharedSources(projectRoot: string): Promise<string> {
  const rootFiles = (await readdir(projectRoot, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name) && !/^home\.mdx?$/.test(entry.name))
    .map((entry) => entry.name);
  const code = (await listFiles(projectRoot, join(projectRoot, 'src'))).filter((file) => SOURCE_FILE.test(file));
  return (await readSources(projectRoot, [...rootFiles, ...code])).map((source) => source.text).join('\n');
}

/** Run the project's own Vite from the copy of the project. */
async function buildCourse(root: string, outDir: string, courseId: string, others: string[]): Promise<void> {
  let vitePackage: string;
  try {
    vitePackage = createRequire(join(root, 'package.json')).resolve('vite/package.json');
  } catch {
    throw new Error('Vite is not installed in the project; install its dependencies or pass distDir');
  }
  const { bin } = JSON.parse(await readFile(vitePackage, 'utf8')) as { bin: string | { vite: string } };
  const script = join(dirname(vitePackage), typeof bin === 'string' ? bin : bin.vite);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VITE_LEARNMD_ROUTER: 'hash',
    // The site shows only this course: no catalog, menu or profile.
    VITE_LEARNMD_COURSE: courseId,
    NODE_ENV: 'production',
  };

  await new Promise<void>((done, fail) => {
    const child = spawn(process.execPath, [script, 'build', '--base', './', '--outDir', outDir, '--emptyOutDir'], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    const keep = (chunk: Buffer) => (log = (log + chunk.toString()).slice(-4000));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', fail);
    child.on('close', (code) => {
      if (code === 0) return done();
      const imported = others.find((id) => log.includes(`courses/${id}/`));
      fail(
        new Error(
          imported
            ? `The site imports files of the course "${imported}", which is not selected. ` +
                `Load courses with import.meta.glob, or export that course too.\n${log}`
            : `Vite build failed (${code}):\n${log}`
        )
      );
    });
  });
}

/** Fail if the build holds content of other courses or of site pages. */
async function verifyContent(
  distDir: string,
  course: Course,
  others: CourseFiles[],
  pages: Source[],
  shared: string
): Promise<string[]> {
  const files = (await listFiles(distDir)).filter((file) => TEXT_FILE.test(file));
  const output = unescapeText((await readSources(distDir, files)).map((source) => source.text).join('\n'));
  const selected = course.sources.map((source) => source.text).join('\n');
  const leaks = findLeaks(output, [...others.flatMap((other) => other.sources), ...pages], selected, shared);

  const found = leaks.filter((leak) => !leak.shared).map((leak) => `${leak.source}: "${leak.text.slice(0, 60)}"`);
  for (const other of others) {
    if (output.includes(`courses/${other.id}/`) && !shared.includes(`courses/${other.id}/`)) {
      found.push(`files of courses/${other.id}/`);
    }
  }
  if (found.length) {
    throw new Error(
      `The build of "${course.id}" contains content that was not selected (${found.length}):\n` +
        found.slice(0, 5).join('\n')
    );
  }

  const warnings: string[] = [];
  const kept = [...new Set(leaks.map((leak) => leak.source))];
  if (kept.length) {
    warnings.push(`Text of these files is also in shared code of the site and stays in the package: ${kept.join(', ')}`);
  }
  // Without this, a search that finds nothing would prove nothing.
  const own = course.sources.flatMap((source) => fragments(source.text));
  if (own.length && !own.some((fragment) => output.includes(fragment))) {
    warnings.push(
      `The text of "${course.id}" was not found in the build, so the absence of other courses could not be checked.`
    );
  }
  return warnings;
}

/**
 * The launch URL needs a hash. LMSs differ in how they treat "#" in a manifest
 * href or in item parameters (some encode or drop it), so a plain page redirects.
 * Query parameters added by the LMS are kept.
 */
function launchPage(courseId: string, title: string, version: ScormVersion): string {
  const hint = `learnmdScorm=${version}`;
  const target = JSON.stringify(`#/courses/${courseId}`);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${escapeXml(title)}</title>
<script>var q = window.location.search; window.location.replace('index.html' + q + (q ? '&' : '?') + '${hint}' + ${target});</script>
</head>
<body><a href="index.html?${hint}#/courses/${courseId}">${escapeXml(title)}</a></body>
</html>
`;
}

async function readBuild(distDir: string, warnings: string[]): Promise<ZipEntry[]> {
  const index = await readText(join(distDir, 'index.html'));
  if (!index) throw new Error(`No index.html in ${distDir}`);
  // Scripts and styles only: a missing favicon does no harm.
  const tags = index.match(/<(?:script|link)\b[^>]*>/gi) ?? [];
  if (tags.some((tag) => !/rel=["']icon["']/.test(tag) && /\b(?:src|href)=["']\/(?!\/)/.test(tag))) {
    warnings.push('index.html has root-relative URLs ("/..."): they will not load inside an LMS. Build with base "./".');
  }
  const entries: ZipEntry[] = [];
  for (const name of await listFiles(distDir)) {
    if (name === MANIFEST || name === LAUNCH || /\.zip$/i.test(name)) continue;
    entries.push({ name, data: await readFile(join(distDir, name)) });
  }
  return entries;
}

function selection(options: ExportScormOptions): string[] {
  const ids = options.courseIds ?? (options.courseId === undefined ? [] : [options.courseId]);
  if (!ids.length) throw new Error('Choose at least one course');
  for (const id of ids) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(id) || id.includes('..')) {
      throw new Error(`Invalid course id: ${JSON.stringify(id)}`);
    }
  }
  const repeated = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (repeated.length) throw new Error(`Course chosen more than once: ${[...new Set(repeated)].join(', ')}`);
  return ids;
}

const fileName = (ids: string[], version: ScormVersion) => {
  const joined = ids.join('-');
  return `${joined.length <= 60 ? joined : `learnmd-${ids.length}-courses`}-scorm-${version}.zip`;
};

export async function exportScorm(options: ExportScormOptions): Promise<ExportScormResult> {
  const { version } = options;
  if (version !== '1.2' && version !== '2004') throw new Error(`Unsupported SCORM version: ${version}`);
  const ids = selection(options);
  const projectRoot = resolve(options.projectRoot);
  const groups = options.combined ? [ids] : ids.map((id) => [id]);
  if (options.outFile && groups.length > 1) throw new Error('outFile names one package: use outDir, or combined');
  if (options.distDir && ids.length > 1) throw new Error('distDir is a build of one course: choose one course');

  // Everything that can be wrong is checked before the first build.
  const courses: Course[] = [];
  for (const id of ids) courses.push(await readCourse(projectRoot, id));
  const coursesDir = join(projectRoot, 'courses');
  const excluded: CourseFiles[] = [];
  for (const entry of await readdir(coursesDir, { withFileTypes: true })) {
    if (entry.isDirectory() && !ids.includes(entry.name)) excluded.push(await readCourseFiles(projectRoot, entry.name));
  }
  const pages = await readSources(projectRoot, await sitePages(projectRoot));
  const shared = await sharedSources(projectRoot);

  const siteWarnings: string[] = [];
  if (/\bBrowserRouter\b|\bcreateBrowserRouter\b/.test(await readText(join(projectRoot, 'src', 'App.tsx')))) {
    siteWarnings.push('src/App.tsx uses BrowserRouter: course links will not work inside an LMS. Use a hash router.');
  }
  if (!(await readText(join(projectRoot, 'learnmd.config.ts'))).includes('ScormPlugin')) {
    siteWarnings.push('learnmd.config.ts does not add ScormPlugin: the LMS will not receive progress or completion.');
  }
  if (options.title && groups.length > 1) siteWarnings.push('title was ignored: it names a single package.');

  const builds = new Map<string, { entries: ZipEntry[]; warnings: string[] }>();
  for (const course of courses) {
    // Every course but this one, selected or not, stays out of its build.
    const others = [...courses.filter((other) => other !== course), ...excluded];
    const warnings = [...course.warnings];
    if (options.distDir) {
      const distDir = resolve(options.distDir);
      const entries = await readBuild(distDir, warnings);
      warnings.push(...(await verifyContent(distDir, course, others, pages, shared)));
      builds.set(course.id, { entries, warnings });
      continue;
    }
    const output = await mkdtemp(join(tmpdir(), 'learnmd-scorm-'));
    try {
      const courseText = course.sources.map((source) => source.text).join('\n');
      const workspace = await createWorkspace(projectRoot, course.id, courseText);
      try {
        await buildCourse(workspace.root, output, course.id, others.map((other) => other.id));
        if (workspace.skipped.length) {
          warnings.push(`Site downloads left out of the package: ${workspace.skipped.join(', ')}`);
        }
      } finally {
        await workspace.remove();
      }
      const entries = await readBuild(output, warnings);
      warnings.push(...(await verifyContent(output, course, others, pages, shared)));
      builds.set(course.id, { entries, warnings });
    } finally {
      await rm(output, { recursive: true, force: true });
    }
  }

  const packages: ScormPackage[] = [];
  for (const group of groups) {
    const members = courses.filter((course) => group.includes(course.id));
    members.sort((a, b) => group.indexOf(a.id) - group.indexOf(b.id));
    const several = members.length > 1;
    const warnings = [...siteWarnings];
    const entries: ZipEntry[] = [];
    const scos: ManifestSco[] = [];
    for (const course of members) {
      const build = builds.get(course.id)!;
      // In a combined package each course has its own folder.
      const folder = several ? `${course.id}/` : '';
      const title = several ? course.title : firstTitle(groups.length === 1 ? options.title : undefined, course.title);
      const own = [
        ...build.entries,
        { name: LAUNCH, data: Buffer.from(launchPage(course.id, title, version)) },
      ].map((entry) => ({ name: folder + entry.name, data: entry.data }));
      entries.push(...own);
      scos.push({ courseId: course.id, title, launch: folder + LAUNCH, files: own.map((entry) => entry.name) });
      warnings.push(...build.warnings);
    }
    const title = several
      ? firstTitle(options.title, members.map((course) => course.title).join(' · '))
      : scos[0].title;
    entries.unshift({ name: MANIFEST, data: Buffer.from(createManifest({ version, title, scos })) });

    const target = resolve(
      options.outFile ?? join(options.outDir ?? projectRoot, fileName(group, version))
    );
    const safeName = basename(target).replace(/\s+/g, '-');
    if (safeName !== basename(target)) warnings.push(`Spaces removed from the file name (SAP requires it): ${safeName}`);
    const file = join(dirname(target), safeName);
    const zip = createZip(entries);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, zip);
    packages.push({ courseIds: group, file, files: entries.map((e) => e.name), bytes: zip.length, warnings: [...new Set(warnings)] });
  }
  // With the single-course form, the package is also returned at the top level.
  return options.courseIds ? { packages } : { ...packages[0], packages };
}
