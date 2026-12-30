/** Builds a LearnMD project and wraps it in a SCORM package. Node only. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { ScormVersion } from '../api.js';
import { createManifest, escapeXml } from './manifest.js';
import { createZip, type ZipEntry } from './zip.js';

export interface ExportScormOptions {
  projectRoot: string;
  courseId: string;
  /** Defaults to `<projectRoot>/<courseId>-scorm-<version>.zip`. */
  outFile?: string;
  version: ScormVersion;
  title?: string;
  /** An existing build (relative base, hash router). The project is not built then. */
  distDir?: string;
}

export interface ExportScormResult {
  file: string;
  /** Paths inside the package. */
  files: string[];
  bytes: number;
  warnings: string[];
}

const LAUNCH = 'scorm-launch.html';
const MANIFEST = 'imsmanifest.xml';

const readText = async (path: string) => (existsSync(path) ? readFile(path, 'utf8') : '');

function courseTitle(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  if (!value || typeof value !== 'object') return undefined;
  const titles = value as Record<string, unknown>;
  const title = titles.en ?? Object.values(titles)[0];
  return typeof title === 'string' && title ? title : undefined;
}

async function listFiles(root: string, dir = root): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(root, path)));
    else if (entry.isFile()) files.push(relative(root, path).split('\\').join('/'));
  }
  return files.sort();
}

/** Run the project's own Vite from the project folder. */
async function buildProject(projectRoot: string, outDir: string, courseId: string): Promise<void> {
  let vitePackage: string;
  try {
    vitePackage = createRequire(join(projectRoot, 'package.json')).resolve('vite/package.json');
  } catch {
    throw new Error(`Vite is not installed in ${projectRoot}; install its dependencies or pass distDir`);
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
      cwd: projectRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    const keep = (chunk: Buffer) => (log = (log + chunk.toString()).slice(-4000));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? done() : fail(new Error(`Vite build failed (${code}):\n${log}`))));
  });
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

export async function exportScorm(options: ExportScormOptions): Promise<ExportScormResult> {
  const { courseId, version } = options;
  if (version !== '1.2' && version !== '2004') throw new Error(`Unsupported SCORM version: ${version}`);
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(courseId) || courseId.includes('..')) {
    throw new Error(`Invalid course id: ${JSON.stringify(courseId)}`);
  }
  const projectRoot = resolve(options.projectRoot);
  const courseDir = join(projectRoot, 'courses', courseId);
  const configPath = join(courseDir, 'learnmd.json');
  if (!existsSync(configPath)) throw new Error(`Course not found: ${configPath}`);
  const course = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, '')) as {
    title?: unknown;
    plan?: { lessons?: Array<{ slug?: string; status?: string }> };
  };
  // The first title that is still there once XML-invalid characters are removed.
  const title =
    [options.title, courseTitle(course.title)].find((value) => value && escapeXml(value).trim()) ?? courseId;
  const warnings: string[] = [];

  const unready = (course.plan?.lessons ?? []).filter((lesson) => lesson.status !== 'ready');
  if (unready.length) {
    warnings.push(
      `The course plan has ${unready.length} lesson(s) that are not ready: ${unready.map((l) => l.slug).join(', ')}`
    );
  }
  if (/\bBrowserRouter\b|\bcreateBrowserRouter\b/.test(await readText(join(projectRoot, 'src', 'App.tsx')))) {
    warnings.push('src/App.tsx uses BrowserRouter: course links will not work inside an LMS. Use a hash router.');
  }
  if (!(await readText(join(projectRoot, 'learnmd.config.ts'))).includes('ScormPlugin')) {
    warnings.push('learnmd.config.ts does not add ScormPlugin: the LMS will not receive progress or completion.');
  }

  const outFile = resolve(options.outFile ?? join(projectRoot, `${courseId}-scorm-${version}.zip`));
  const safeName = basename(outFile).replace(/\s+/g, '-');
  if (safeName !== basename(outFile)) warnings.push(`Spaces removed from the file name (SAP requires it): ${safeName}`);
  const file = join(dirname(outFile), safeName);

  const temp = options.distDir ? undefined : await mkdtemp(join(tmpdir(), 'learnmd-scorm-'));
  try {
    const distDir = temp ?? resolve(options.distDir!);
    if (temp) await buildProject(projectRoot, temp, courseId);

    const index = await readText(join(distDir, 'index.html'));
    if (!index) throw new Error(`No index.html in ${distDir}`);
    // Scripts and styles only: a missing favicon does no harm.
    const tags = index.match(/<(?:script|link)\b[^>]*>/g) ?? [];
    if (tags.some((tag) => !/rel=["']icon["']/.test(tag) && /\b(?:src|href)=["']\/(?!\/)/.test(tag))) {
      warnings.push('index.html has root-relative URLs ("/..."): they will not load inside an LMS. Build with base "./".');
    }

    const entries: ZipEntry[] = [];
    // Vite keeps the paths of globbed course files as keys in the bundle.
    const otherCourses = (await readdir(join(projectRoot, 'courses'), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && entry.name !== courseId)
      .map((entry) => entry.name);
    const included = new Set<string>();
    for (const name of await listFiles(distDir)) {
      const path = join(distDir, name);
      if (name === MANIFEST || name === LAUNCH || resolve(path) === file) continue;
      const data = await readFile(path);
      if (/\.(?:js|mjs|html)$/.test(name)) {
        const text = data.toString('utf8');
        for (const other of otherCourses) if (text.includes(`courses/${other}/`)) included.add(other);
      }
      entries.push({ name, data });
    }
    if (included.size) {
      warnings.push(
        `The package also contains ${included.size} other course(s): ${[...included].join(', ')}. ` +
          'A site that honours VITE_LEARNMD_COURSE hides them, but their content is still in the files.'
      );
    }
    entries.push({ name: LAUNCH, data: Buffer.from(launchPage(courseId, title, version)) });
    const manifest = createManifest({
      version,
      courseId,
      title,
      launch: LAUNCH,
      files: entries.map((entry) => entry.name),
    });
    entries.unshift({ name: MANIFEST, data: Buffer.from(manifest) });

    const zip = createZip(entries);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, zip);
    return { file, files: entries.map((entry) => entry.name), bytes: zip.length, warnings };
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}
