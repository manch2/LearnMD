import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { exportScorm } from './index.js';
import { findLeaks, fragments, unescapeText } from './leaks.js';

function unzip(file: string): Map<string, string> {
  const buffer = readFileSync(file);
  const end = buffer.length - 22;
  let at = buffer.readUInt32LE(end + 16);
  const files = new Map<string, string>();
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i++) {
    const size = buffer.readUInt32LE(at + 20);
    const length = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const start = local + 30 + length;
    const body = buffer.subarray(start, start + size);
    files.set(
      buffer.toString('utf8', at + 46, at + 46 + length),
      (buffer.readUInt16LE(at + 10) === 8 ? inflateRawSync(body) : body).toString('utf8')
    );
    at += 46 + length;
  }
  return files;
}

/**
 * Stands in for Vite: "bundles" every course and page it can see from where it
 * runs, and copies public/.
 */
const FAKE_VITE = `
const fs = require('fs'), path = require('path');
require(path.resolve('node_modules/helper'));
const args = process.argv.slice(2), out = args[args.indexOf('--outDir') + 1];
const walk = (dir) => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? walk(dir + '/' + e.name) : [dir + '/' + e.name]);
const files = [...walk('courses'), ...walk('pages'), 'home.mdx', 'src/App.tsx'];
const bundle = files.map((f) => JSON.stringify(f) + ':' + JSON.stringify(fs.readFileSync(f, 'utf8'))).join(',');
fs.mkdirSync(out + '/assets', { recursive: true });
fs.writeFileSync(out + '/assets/app.js', 'const m={' + bundle + '}');
fs.writeFileSync(out + '/index.html', [process.env.VITE_LEARNMD_ROUTER, process.env.VITE_LEARNMD_COURSE,
  args[args.indexOf('--base') + 1], process.cwd()].join('|'));
for (const file of walk('public')) {
  const to = out + file.slice('public'.length);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(file, to);
}
// A tool cache: it must land in the copy, not in the project.
fs.mkdirSync('node_modules/.vite-temp', { recursive: true });
`;

const text = (id: string) => `La lección exclusiva del curso ${id} explica algo que nadie más debe leer`;
const PAGE = 'Esta página del sitio cuenta la historia completa del proyecto de grado';
const SHARED = 'Un aviso que el componente compartido repite en todas partes del sitio';

let area: string;
let root: string;
let out: string;

async function put(path: string, content: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

beforeEach(async () => {
  // A space in the path, and room next to the project for the build copy.
  area = await mkdtemp(join(tmpdir(), 'scorm select '));
  root = join(area, 'my project');
  out = join(area, 'out');
  for (const id of ['git', 'sql', 'secreto']) {
    await put(`courses/${id}/learnmd.json`, JSON.stringify({ title: `Curso de ${id}` }));
    await put(`courses/${id}/lessons/uno.mdx`, `# T\n\n${text(id)}.\n`);
  }
  await put('pages/proyecto.mdx', `# Proyecto\n\n${PAGE}\n\n${SHARED}\n`);
  await put('home.mdx', 'Bienvenida larga a la portada del sitio de cursos cortos');
  await put('src/App.tsx', `export const aviso = '${SHARED}';`);
  await put('learnmd.config.ts', 'ScormPlugin');
  await put('package.json', '{}');
  await put('public/favicon.svg', '<svg/>');
  await put('public/descargas/viejo.zip', 'zip');
  await put('node_modules/vite/package.json', JSON.stringify({ name: 'vite', bin: { vite: 'bin.js' } }));
  await put('node_modules/vite/bin.js', FAKE_VITE);
  await put('node_modules/helper/index.js', '');
});

afterEach(async () => {
  await rm(area, { recursive: true, force: true });
});

/** The project is untouched and no temporary folder is left behind. */
function expectClean() {
  expect(readdirSync(area).filter((name) => name !== 'out')).toEqual(['my project']);
  expect(readFileSync(join(root, 'pages/proyecto.mdx'), 'utf8')).toContain(PAGE);
  expect(existsSync(join(root, 'node_modules/helper/index.js'))).toBe(true);
  expect(existsSync(join(root, 'node_modules/.vite-temp'))).toBe(false);
  expect(existsSync(join(root, 'courses/secreto/lessons/uno.mdx'))).toBe(true);
}

const everything = (files: Map<string, string>, folder = '') =>
  [...files].filter(([name]) => name.startsWith(folder)).map(([, data]) => data).join('\n');

describe('selective export', () => {
  it('writes one package per course with nothing else in it', async () => {
    const { packages, file } = await exportScorm({ projectRoot: root, courseIds: ['sql', 'git'], version: '1.2', outDir: out });
    expect(file).toBeUndefined();
    expect(packages.map((p) => [p.courseIds, p.file])).toEqual([
      [['sql'], join(out, 'sql-scorm-1.2.zip')],
      [['git'], join(out, 'git-scorm-1.2.zip')],
    ]);
    for (const [index, id] of ['sql', 'git'].entries()) {
      const files = unzip(packages[index].file);
      const content = everything(files);
      expect(content).toContain(text(id));
      for (const other of ['sql', 'git', 'secreto'].filter((o) => o !== id)) expect(content).not.toContain(text(other));
      expect(content).not.toContain(PAGE);
      expect(files.get('index.html')).toContain(`hash|${id}|./|`);
      // Built next to the project, so that relative paths keep working.
      expect(dirname(files.get('index.html')!.split('|')[3])).toContain('scorm select');
      expect([...files.keys()]).toContain('favicon.svg');
      expect([...files.keys()].some((name) => name.endsWith('viejo.zip'))).toBe(false);
      expect(packages[index].warnings.join(' ')).toContain('left out of the package: descargas');
      // The notice is written in the site's code, so it stays and is reported.
      expect(packages[index].warnings.join(' ')).toContain('pages/proyecto.mdx');
    }
    expectClean();
  });

  it.each(['1.2', '2004'] as const)('combines courses into one SCO each, in order (%s)', async (version) => {
    const { packages } = await exportScorm({
      projectRoot: root, courseIds: ['sql', 'git'], combined: true, version, outDir: out, title: 'Dos cursos',
    });
    expect(packages).toHaveLength(1);
    expect(packages[0].courseIds).toEqual(['sql', 'git']);
    const files = unzip(packages[0].file);
    const doc = new JSDOM(files.get('imsmanifest.xml')!, { contentType: 'text/xml' }).window.document;
    const items = [...doc.getElementsByTagName('item')];
    const resources = [...doc.getElementsByTagName('resource')];
    expect(items.map((item) => item.getElementsByTagName('title')[0].textContent)).toEqual(['Curso de sql', 'Curso de git']);
    expect(items.map((item) => item.getAttribute('identifierref'))).toEqual(resources.map((r) => r.getAttribute('identifier')));
    expect(new Set(resources.map((r) => r.getAttribute('identifier'))).size).toBe(2);
    expect(resources.map((r) => r.getAttribute('href'))).toEqual(['sql/scorm-launch.html', 'git/scorm-launch.html']);
    const listed = [...doc.getElementsByTagName('file')].map((f) => decodeURIComponent(f.getAttribute('href')!));
    expect(listed.sort()).toEqual([...files.keys()].filter((name) => name !== 'imsmanifest.xml').sort());
    expect(doc.getElementsByTagName('imsss:controlMode')).toHaveLength(version === '2004' ? 1 : 0);
    expect(everything(files, 'sql/')).toContain(text('sql'));
    expect(everything(files, 'sql/')).not.toContain(text('git'));
    expect(everything(files, 'git/')).toContain(text('git'));
    expect(everything(files)).not.toContain(text('secreto'));
    expectClean();
  });

  it('keeps a download the course links', async () => {
    await put('courses/sql/lessons/dos.mdx', '[datos](/descargas/viejo.zip)');
    const { packages } = await exportScorm({ projectRoot: root, courseIds: ['sql'], version: '1.2', outDir: out });
    expect(packages[0].warnings.join(' ')).not.toContain('left out');
  });

  it('fails, and writes nothing, when other content reaches the build', async () => {
    // A tool that reads the original project instead of the copy.
    await put('node_modules/vite/bin.js', FAKE_VITE.replace("walk('courses')", `walk(${JSON.stringify(join(root, 'courses'))})`));
    await expect(exportScorm({ projectRoot: root, courseIds: ['sql'], version: '1.2', outDir: out })).rejects.toThrow(
      /content that was not selected[\s\S]*courses\/(git|secreto)\/lessons\/uno\.mdx/
    );
    expect(existsSync(out)).toBe(false);
    expectClean();
  });

  it('checks a given build the same way', async () => {
    await put('built/index.html', '<!DOCTYPE html>');
    await put('built/app.js', `"${text('sql')}" "${text('git')}"`);
    await expect(
      exportScorm({ projectRoot: root, courseIds: ['sql'], version: '1.2', distDir: join(root, 'built'), outDir: out })
    ).rejects.toThrow('not selected');
    await put('built/app.js', 'nothing readable');
    const { packages } = await exportScorm({
      projectRoot: root, courseIds: ['sql'], version: '1.2', distDir: join(root, 'built'), outDir: out,
    });
    expect(packages[0].warnings.join(' ')).toContain('could not be checked');
  });

  it('says when the site imports a course that was not chosen', async () => {
    await put('node_modules/vite/bin.js', 'console.error("Could not resolve ../courses/git/lessons/uno.mdx"); process.exit(1)');
    await expect(exportScorm({ projectRoot: root, courseIds: ['sql'], version: '1.2', outDir: out })).rejects.toThrow(
      'imports files of the course "git", which is not selected'
    );
    await put('node_modules/vite/bin.js', 'console.error("boom"); process.exit(2)');
    await expect(exportScorm({ projectRoot: root, courseIds: ['sql'], version: '1.2', outDir: out })).rejects.toThrow('boom');
    expectClean();
  });

  it('rejects a bad selection before building', async () => {
    await put('node_modules/vite/bin.js', 'process.exit(99)');
    const run = (options: object) => exportScorm({ projectRoot: root, version: '1.2', outDir: out, ...options });
    await expect(run({ courseIds: [] })).rejects.toThrow('at least one');
    await expect(run({ courseIds: ['sql', 'sql'] })).rejects.toThrow('more than once: sql');
    await expect(run({ courseIds: ['sql', 'nope'] })).rejects.toThrow('Course not found');
    await expect(run({ courseIds: ['sql', '../git'] })).rejects.toThrow('Invalid course id');
    await expect(run({ courseIds: ['sql', 'git'], outFile: join(out, 'a.zip') })).rejects.toThrow('use outDir');
    await expect(run({ courseIds: ['sql', 'git'], distDir: root })).rejects.toThrow('one course');
  });
});

describe('leak detection', () => {
  it('takes plain prose and reads escaped output', () => {
    const source = '**Muy importante:** la contraseña nunca se comparte con nadie, `nunca`.';
    expect(fragments(source)).toEqual(['la contraseña nunca se comparte con nadie']);
    const output = unescapeText('"la contrase\\u00f1a nunca se comparte con nadie,"');
    expect(findLeaks(output, [{ name: 'a', text: source }], '', '')).toHaveLength(1);
    expect(findLeaks(output, [{ name: 'a', text: source }], source, '')).toEqual([]);
  });
});
