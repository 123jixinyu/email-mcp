/**
 * Attachment resolution — turns AI-supplied local file paths into nodemailer
 * attachment objects, enforcing existence and size limits.
 *
 * Pure I/O helper, no MCP dependency — fully unit-testable.
 */

import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Attachment } from 'nodemailer/lib/mailer/index.js';

/** AI-supplied attachment input: a local file plus optional overrides. */
export interface AttachmentInput {
  /** Absolute path to the file on disk. */
  path: string;
  /** Override attachment filename (defaults to basename of path). */
  filename?: string;
  /** MIME type override, e.g. `application/pdf`. Defaults to nodemailer's extension-based guess. */
  contentType?: string;
}

/** Per-file size cap (25 MB) — conservative for most SMTP providers. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Total attachment size cap per message (50 MB). */
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

const mb = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);

/**
 * Resolve attachment inputs into nodemailer attachment objects.
 *
 * Validates each file exists and is a regular file, enforces per-file and total
 * size limits, and normalizes into `{ filename, path, contentType? }`. The file
 * is NOT read here — nodemailer reads `path` lazily when sending.
 *
 * @returns nodemailer attachments, or `undefined` when none were supplied (so the
 *   `attachments` field can be omitted from `sendMail` entirely).
 * @throws Error with a descriptive message on missing / non-file / oversized inputs.
 */
export async function resolveAttachments(
  list: AttachmentInput[] | undefined,
): Promise<Attachment[] | undefined> {
  if (!list || list.length === 0) return undefined;

  const attachments: Attachment[] = [];
  let total = 0;

  // eslint-disable-next-line no-restricted-syntax
  for (const input of list) {
    let stats: Stats;
    try {
      // eslint-disable-next-line no-await-in-loop
      stats = await stat(input.path);
    } catch {
      throw new Error(`Attachment file not found or unreadable: ${input.path}`);
    }

    if (!stats.isFile()) {
      throw new Error(`Attachment path is not a file: ${input.path}`);
    }

    const name = input.filename ?? basename(input.path);

    if (stats.size > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment ${name} exceeds 25MB limit (${mb(stats.size)}MB)`);
    }

    total += stats.size;
    if (total > MAX_TOTAL_BYTES) {
      throw new Error(`Total attachments exceed 50MB limit after adding ${name} (${mb(total)}MB)`);
    }

    const attachment: Attachment = {
      filename: name,
      path: input.path,
    };
    if (input.contentType) {
      attachment.contentType = input.contentType;
    }
    attachments.push(attachment);
  }

  return attachments;
}
