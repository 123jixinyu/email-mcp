import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AttachmentInput } from './attachments.js';
import { MAX_ATTACHMENT_BYTES, MAX_TOTAL_BYTES, resolveAttachments } from './attachments.js';

// Create a sparse file of `bytes` logical size (fast; stat reports `bytes`).
async function sparseFile(path: string, bytes: number): Promise<void> {
  await writeFile(path, '');
  await truncate(path, bytes);
}

describe('resolveAttachments', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'att-'));
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('returns undefined for empty or undefined input', async () => {
    await expect(resolveAttachments(undefined)).resolves.toBeUndefined();
    await expect(resolveAttachments([])).resolves.toBeUndefined();
  });

  it('resolves a single file using basename as filename', async () => {
    const file = join(tmpDir, 'quote.pdf');
    await writeFile(file, 'hello');

    const result = await resolveAttachments([{ path: file }]);

    expect(result).toEqual([{ filename: 'quote.pdf', path: file }]);
  });

  it('applies filename and contentType overrides', async () => {
    const file = join(tmpDir, 'data.bin');
    await writeFile(file, 'x');

    const input: AttachmentInput = {
      path: file,
      filename: 'report.pdf',
      contentType: 'application/pdf',
    };

    const result = await resolveAttachments([input]);

    expect(result).toEqual([
      { filename: 'report.pdf', path: file, contentType: 'application/pdf' },
    ]);
  });

  it('throws when a file does not exist', async () => {
    const missing = join(tmpDir, 'nope.pdf');

    await expect(resolveAttachments([{ path: missing }])).rejects.toThrow(
      /not found or unreadable/,
    );
  });

  it('throws when a single file exceeds 25MB', async () => {
    const file = join(tmpDir, 'big.pdf');
    await sparseFile(file, MAX_ATTACHMENT_BYTES + 1);

    await expect(resolveAttachments([{ path: file }])).rejects.toThrow(/exceeds 25MB limit/);
  });

  it('throws when combined size exceeds 50MB but each file is under 25MB', async () => {
    // Each file just over total/3 ⇒ 3 of them exceed 50MB total, none over 25MB alone.
    const each = Math.ceil(MAX_TOTAL_BYTES / 3) + 1;
    const paths = ['a.pdf', 'b.pdf', 'c.pdf'].map((n) => join(tmpDir, n));
    await Promise.all(paths.map(async (p) => sparseFile(p, each)));

    await expect(resolveAttachments(paths.map((path) => ({ path })))).rejects.toThrow(
      /Total attachments exceed 50MB/,
    );
  });

  it('respects the explicit filename in the over-limit error', async () => {
    const file = join(tmpDir, 'big.bin');
    await sparseFile(file, MAX_ATTACHMENT_BYTES + 1);

    await expect(resolveAttachments([{ path: file, filename: '巨型附件.pdf' }])).rejects.toThrow(
      /巨型附件\.pdf exceeds 25MB/,
    );
  });

  it('ignores basename helper noise — rejects a directory path', async () => {
    await expect(resolveAttachments([{ path: tmpDir }])).rejects.toThrow(/not a file/);
  });
});
