import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { exportScorm } from './index.js';
import { crc32 } from './zip.js';

/** CRC-32 written apart from the one under test. */
function referenceCrc(data: Buffer): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function readZip(buffer: Buffer): Map<string, Buffer> {
  const end = buffer.length - 22;
  expect(buffer.readUInt32LE(end)).toBe(0x06054b50);
  const count = buffer.readUInt16LE(end + 10);
  expect(buffer.readUInt16LE(end + 8)).toBe(count);
  const directory = buffer.readUInt32LE(end + 16);
  expect(directory + buffer.readUInt32LE(end + 12)).toBe(end);
  let at = directory;
  let expectedLocal = 0;
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(buffer.readUInt32LE(at)).toBe(0x02014b50);
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);

    expect(local).toBe(expectedLocal);
    expect(buffer.readUInt32LE(local)).toBe(0x04034b50);
    // Version, flags, method, date, CRC, sizes and name length match the directory.
    expect(buffer.subarray(local + 4, local + 30)).toEqual(buffer.subarray(at + 6, at + 32));
    expect(buffer.readUInt16LE(local + 6)).toBe(0x0800);
    expect(buffer.toString('utf8', local + 30, local + 30 + nameLength)).toBe(name);

    const start = local + 30 + nameLength;
    const body = buffer.subarray(start, start + size);
    const data = method === 8 ? inflateRawSync(body) : body;
    expect(data.length).toBe(buffer.readUInt32LE(at + 24));
    expect(referenceCrc(data)).toBe(crc);
    files.set(name, data);
    expectedLocal = start + size;
    at += 46 + nameLength;
  }
  expect(expectedLocal).toBe(directory);
  expect(at).toBe(end);
  return files;
}

/** An archive reader that is not ours must accept the file. */
function checkWithExternalTool(file: string): void {
  const python = 'import sys, zipfile; sys.exit(1 if zipfile.ZipFile(sys.argv[1]).testzip() else 0)';
  const tools: Array<[string, string[]]> = [
    ['unzip', ['-tq', file]],
    ['python', ['-I', '-c', python, file]],
    ['python3', ['-I', '-c', python, file]],
  ];
  for (const [command, args] of tools) {
    // 9009 is the Windows "not installed" alias for python.
    const run = spawnSync(command, args);
    if (run.error || run.status === 9009) continue;
    expect(`${command}: ${run.status}`).toBe(`${command}: 0`);
    return;
  }
  throw new Error('Install unzip or python to validate the package');
}

let root: string;

async function put(path: string, content: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'scorm-test-'));
  await put('courses/demo/learnmd.json', JSON.stringify({
    title: { es: 'Curso <A> & "B"', en: 'Course <A> & "B"' },
    plan: { version: 1, lessons: [{ slug: 'one', status: 'ready' }, { slug: 'two', status: 'draft' }] },
  }));
  await put('src/App.tsx', "import { BrowserRouter } from 'react-router-dom';");
  await put('dist/index.html', '<!DOCTYPE html><script type="module" src="./assets/app.js"></script>');
  await put('dist/assets/app.js', 'console.log(1);'.repeat(200));
  await put('dist/assets/año & más.txt', 'x');
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe.each(['1.2', '2004'] as const)('exportScorm %s', (version) => {
  it('writes a readable package with a complete, well-formed manifest', async () => {
    const result = await exportScorm({
      projectRoot: root,
      courseId: 'demo',
      version,
      distDir: join(root, 'dist'),
      outFile: join(root, 'out', `my course ${version}.zip`),
    });
    expect(result.file.endsWith(`my-course-${version}.zip`)).toBe(true);
    const buffer = readFileSync(result.file);
    expect(result.bytes).toBe(buffer.length);
    const zip = readZip(buffer);
    expect([...zip.keys()]).toEqual(result.files);
    expect(zip.get('assets/año & más.txt')?.toString()).toBe('x');

    const xml = zip.get('imsmanifest.xml')!.toString('utf8');
    // jsdom's XML parser throws on anything not well-formed.
    const doc = new JSDOM(xml, { contentType: 'text/xml' }).window.document;
    expect(doc.getElementsByTagName('schemaversion')[0].textContent).toBe(
      version === '1.2' ? '1.2' : '2004 4th Edition'
    );
    expect(doc.getElementsByTagName('title')[0].textContent).toBe('Course <A> & "B"');
    const namespaces =
      version === '1.2'
        ? {
            xmlns: 'http://www.imsproject.org/xsd/imscp_rootv1p1p2',
            'xmlns:adlcp': 'http://www.adlnet.org/xsd/adlcp_rootv1p2',
          }
        : {
            xmlns: 'http://www.imsglobal.org/xsd/imscp_v1p1',
            'xmlns:adlcp': 'http://www.adlnet.org/xsd/adlcp_v1p3',
            'xmlns:adlseq': 'http://www.adlnet.org/xsd/adlseq_v1p3',
            'xmlns:adlnav': 'http://www.adlnet.org/xsd/adlnav_v1p3',
            'xmlns:imsss': 'http://www.imsglobal.org/xsd/imsss',
          };
    const declared = [...doc.documentElement.attributes]
      .filter((a) => a.name.startsWith('xmlns'))
      .map((a) => [a.name, a.value]);
    expect(Object.fromEntries(declared)).toEqual(namespaces);
    const one = (tag: string) => {
      const found = doc.getElementsByTagName(tag);
      expect(found).toHaveLength(1);
      return found[0];
    };
    expect(one('schema').textContent).toBe('ADL SCORM');
    expect(one('resource').getAttribute('type')).toBe('webcontent');
    expect(one('organizations').getAttribute('default')).toBe(one('organization').getAttribute('identifier'));
    expect(one('item').getAttribute('identifierref')).toBe(one('resource').getAttribute('identifier'));

    const listed = [...doc.getElementsByTagName('file')].map((f) => decodeURIComponent(f.getAttribute('href')!));
    expect(listed.sort()).toEqual(result.files.filter((f) => f !== 'imsmanifest.xml').sort());
    const resource = doc.getElementsByTagName('resource')[0];
    expect(resource.getAttribute('href')).toBe('scorm-launch.html');
    expect(resource.getAttribute(version === '1.2' ? 'adlcp:scormtype' : 'adlcp:scormType')).toBe('sco');
    const launch = zip.get('scorm-launch.html')!.toString();
    expect(launch).toContain(`'learnmdScorm=${version}' + "#/courses/demo"`);
    // Run the launch page to see where it sends the browser.
    let target = '';
    new Function('window', /<script>(.*)<\/script>/.exec(launch)![1])({
      location: { search: '?a=1', replace: (url: string) => (target = url) },
    });
    expect(target).toBe(`index.html?a=1&learnmdScorm=${version}#/courses/demo`);

    expect(result.warnings.join('\n')).toMatch(/not ready: two/);
    expect(result.warnings.join('\n')).toMatch(/BrowserRouter/);
    expect(result.warnings.join('\n')).toMatch(/ScormPlugin/);

    checkWithExternalTool(result.file);
  });
});

describe('zip and titles', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });

  it('falls back when the given title would be empty', async () => {
    for (const title of ['', '   ', '\u0001']) {
      const result = await exportScorm({ projectRoot: root, courseId: 'demo', version: '1.2', title, distDir: join(root, 'dist') });
      const xml = readZip(readFileSync(result.file)).get('imsmanifest.xml')!.toString();
      expect(xml).toContain('<title>Course &lt;A&gt; &amp; &quot;B&quot;</title>');
    }
  });
});

describe('other courses', () => {
  it('warns when their content is still in the build', async () => {
    await put('courses/extra/learnmd.json', '{}');
    await put('courses/unused/learnmd.json', '{}');
    await put('multi/index.html', '<!DOCTYPE html>');
    await put('multi/assets/app.js', 'const m={"../courses/demo/learnmd.json":1,"../courses/extra/learnmd.json":2}');
    const run = () => exportScorm({ projectRoot: root, courseId: 'demo', version: '1.2', distDir: join(root, 'multi') });
    const warning = (await run()).warnings.find((w) => w.includes('other course'));
    expect(warning).toContain('1 other course(s): extra.');
    await put('multi/assets/app.js', 'const m={"../courses/demo/learnmd.json":1}');
    expect((await run()).warnings.join(' ')).not.toContain('other course');
    await rm(join(root, 'courses/extra'), { recursive: true });
    await rm(join(root, 'courses/unused'), { recursive: true });
  });
});

describe('exportScorm errors', () => {
  it('rejects path traversal and unknown courses or versions', async () => {
    for (const courseId of ['..', '../demo', 'a/b', 'a\\b', '', '.hidden', 'a..b']) {
      await expect(exportScorm({ projectRoot: root, courseId, version: '1.2' })).rejects.toThrow('Invalid course id');
    }
    await expect(exportScorm({ projectRoot: root, courseId: 'nope', version: '1.2' })).rejects.toThrow('not found');
    await expect(exportScorm({ projectRoot: root, courseId: 'demo', version: '1.3' as never })).rejects.toThrow('version');
  });

  it('builds with the project Vite and always removes the temp folder', async () => {
    const temps = () => readdirSync(tmpdir()).filter((n) => n.startsWith('learnmd-scorm-')).length;
    const before = temps();
    await put('package.json', '{}');
    await put('node_modules/vite/package.json', JSON.stringify({ name: 'vite', bin: { vite: 'bin.js' } }));
    await put('node_modules/vite/bin.js', `
      const fs = require('fs'), a = process.argv.slice(2);
      const out = a[a.indexOf('--outDir') + 1];
      const seen = [process.env.VITE_LEARNMD_ROUTER, process.env.VITE_LEARNMD_COURSE, a[a.indexOf('--base') + 1]];
      fs.writeFileSync(out + '/index.html', seen.join(' '));
    `);
    const result = await exportScorm({ projectRoot: root, courseId: 'demo', version: '1.2' });
    expect(readZip(readFileSync(result.file)).get('index.html')!.toString()).toBe('hash demo ./');
    expect(existsSync(result.file)).toBe(true);
    await put('node_modules/vite/bin.js', 'console.error("boom"); process.exit(2);');
    await expect(exportScorm({ projectRoot: root, courseId: 'demo', version: '1.2' })).rejects.toThrow('boom');
    expect(temps()).toBe(before);
  });
});
