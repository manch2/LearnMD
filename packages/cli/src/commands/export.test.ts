import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { exportScormCourse } from './export';

let root = '';

describe('export scorm', () => {
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function project() {
    root = await mkdtemp(join(tmpdir(), 'learnmd-export-'));
    await mkdir(join(root, 'courses', 'git'), { recursive: true });
    await writeFile(join(root, 'courses', 'git', 'learnmd.json'), '{}');
    return root;
  }

  it('passes the course to the packager', async () => {
    const outFile = resolve(await project(), 'git-scorm-1.2.zip');
    const exportScorm = vi.fn().mockResolvedValue({ file: outFile, warnings: ['check'] });
    const result = await exportScormCourse(root, undefined, { title: 'Git' }, async () => ({ exportScorm }));
    expect(exportScorm).toHaveBeenCalledWith({ projectRoot: root, courseId: 'git', outFile, version: '1.2', title: 'Git' });
    expect(result).toEqual({ course: 'git', version: '1.2', outFile, warnings: ['check'] });
  });

  it('rejects an unknown SCORM version', async () => {
    await project();
    await expect(exportScormCourse(root, 'git', { scormVersion: '3' })).rejects.toMatchObject({
      code: 'INVALID_SCORM_VERSION',
    });
  });
});
