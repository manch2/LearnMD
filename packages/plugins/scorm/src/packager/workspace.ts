/**
 * A throwaway copy of the project that holds only one course, so that a build
 * cannot include the others: Vite resolves `import.meta.glob` at build time.
 */
import { existsSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

/** Same order in every language and machine, unlike `localeCompare`. */
const byCode = (a: string, b: string) => Number(a > b) - Number(a < b);

/** Folders of downloads a site offers; no course needs them unless it links one. */
const DOWNLOAD_DIRS = ['descargas', 'downloads', 'documento'];
const SKIPPED_ROOT = new Set(['node_modules', 'dist', '.git', '.turbo', 'coverage']);

export interface Workspace {
  root: string;
  /** Public files left out. */
  skipped: string[];
  remove(): Promise<void>;
}

export async function listFiles(root: string, dir = root): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(root, path)));
    else if (entry.isFile()) files.push(relative(root, path).split(sep).join('/'));
  }
  return files.sort(byCode);
}

/** Site pages and the home page: replaced by empty ones so that imports still resolve. */
export async function sitePages(projectRoot: string): Promise<string[]> {
  const pages = await listFiles(projectRoot, join(projectRoot, 'pages'));
  const home = ['home.mdx', 'home.md'].filter((name) => existsSync(join(projectRoot, name)));
  return [...home, ...pages.filter((file) => /\.mdx?$/.test(file))];
}

/**
 * node_modules is a real folder with one link per package: tools that write
 * into node_modules then write into the copy, not into the project.
 */
async function linkModules(from: string, to: string, links: string[]): Promise<void> {
  if (!existsSync(from)) return;
  await mkdir(to, { recursive: true });
  for (const name of await readdir(from)) {
    if (name.startsWith('.')) continue;
    const target = join(from, name);
    if (!(await stat(target).catch(() => null))?.isDirectory()) continue;
    const link = join(to, name);
    await symlink(target, link, 'junction');
    links.push(link);
  }
}

async function removeWorkspace(base: string, links: string[]): Promise<void> {
  // Links go first and one by one: their targets are never touched.
  for (const link of links) {
    if ((await lstat(link).catch(() => null))?.isSymbolicLink()) await unlink(link);
  }
  await rm(base, { recursive: true, force: true, maxRetries: 3 });
}

/**
 * Next to the project, so that paths such as `../packages` in its configuration
 * still resolve; in the system temp folder if that place cannot be written.
 */
async function createBase(projectRoot: string): Promise<string> {
  try {
    return await mkdtemp(join(dirname(projectRoot), '.learnmd-scorm-'));
  } catch {
    return await mkdtemp(join(tmpdir(), '.learnmd-scorm-'));
  }
}

export async function createWorkspace(projectRoot: string, courseId: string, courseText: string): Promise<Workspace> {
  const base = await createBase(projectRoot);
  const links: string[] = [];
  const skipped: string[] = [];
  const remove = () => removeWorkspace(base, links);
  try {
    const root = base;
    const publicDir = join(projectRoot, 'public');
    for (const name of await readdir(projectRoot)) {
      if (SKIPPED_ROOT.has(name) || name.startsWith('.learnmd-scorm-') || /\.zip$/i.test(name)) continue;
      await cp(join(projectRoot, name), join(root, name), {
        recursive: true,
        dereference: true,
        filter: (source) => {
          const path = relative(projectRoot, source).split(sep);
          if (path.includes('node_modules')) return false;
          if (path[0] === 'courses' && path.length === 2) {
            // Files directly in courses/ stay; other course folders do not.
            return path[1] === courseId || /\.[^.]+$/.test(path[1]);
          }
          if (resolve(source).startsWith(publicDir + sep)) {
            const inPublic = relative(publicDir, source).split(sep);
            const file = inPublic[inPublic.length - 1];
            const download =
              (inPublic.length === 1 && DOWNLOAD_DIRS.includes(file)) || /\.(zip|docx)$/i.test(file);
            if (download && !courseText.includes(file)) {
              skipped.push(inPublic.join('/'));
              return false;
            }
          }
          return true;
        },
      });
    }
    for (const page of await sitePages(projectRoot)) await writeFile(join(root, page), '\n');
    await linkModules(join(projectRoot, 'node_modules'), join(root, 'node_modules'), links);
    return { root, skipped, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}

export const readText = async (path: string) => (existsSync(path) ? readFile(path, 'utf8') : '');
