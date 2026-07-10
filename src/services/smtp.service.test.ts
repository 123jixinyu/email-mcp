import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IConnectionManager } from '../connections/types.js';
import type RateLimiter from '../safety/rate-limiter.js';
import type ImapService from './imap.service.js';
import SmtpService from './smtp.service.js';

// ---------------------------------------------------------------------------
// Mock helpers
// ---------------------------------------------------------------------------

function createMockTransport() {
  return {
    sendMail: vi.fn().mockResolvedValue({ messageId: '<test@example.com>' }),
  };
}

function createMockConnectionManager(mockTransport: ReturnType<typeof createMockTransport>) {
  return {
    getAccount: vi.fn().mockReturnValue({
      name: 'test',
      email: 'test@example.com',
      fullName: 'Test User',
      username: 'test@example.com',
      imap: { host: 'imap.example.com', port: 993, tls: true, starttls: false, verifySsl: true },
      smtp: { host: 'smtp.example.com', port: 465, tls: true, starttls: false, verifySsl: true },
    }),
    getAccountNames: vi.fn().mockReturnValue(['test']),
    getImapClient: vi.fn(),
    getSmtpTransport: vi.fn().mockResolvedValue(mockTransport),
    closeAll: vi.fn(),
  } satisfies IConnectionManager;
}

function createMockRateLimiter(allowed = true) {
  return {
    tryConsume: vi.fn().mockReturnValue(allowed),
    remaining: vi.fn().mockReturnValue(allowed ? 9 : 0),
  } as unknown as RateLimiter;
}

function createMockImapService() {
  return {
    getEmail: vi.fn().mockResolvedValue({
      messageId: '<orig@example.com>',
      references: [],
      from: { name: 'Sender', address: 'sender@example.com' },
      to: [{ name: 'Us', address: 'test@example.com' }],
      cc: [],
      subject: 'Orig',
      date: '2026-01-01',
      bodyText: 'original body',
      bodyHtml: undefined,
    }),
  } as unknown as ImapService;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SmtpService', () => {
  let transport: ReturnType<typeof createMockTransport>;
  let connections: ReturnType<typeof createMockConnectionManager>;
  let rateLimiter: RateLimiter;
  let service: SmtpService;

  beforeEach(() => {
    transport = createMockTransport();
    connections = createMockConnectionManager(transport);
    rateLimiter = createMockRateLimiter(true);
    service = new SmtpService(connections, rateLimiter, createMockImapService());
  });

  describe('sendEmail', () => {
    it('sends email via SMTP transport', async () => {
      const result = await service.sendEmail('test', {
        to: ['recipient@example.com'],
        subject: 'Hello',
        body: 'World',
      });

      expect(result).toEqual({
        messageId: '<test@example.com>',
        status: 'sent',
      });
      expect(transport.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: '"Test User" <test@example.com>',
          to: 'recipient@example.com',
          subject: 'Hello',
          text: 'World',
        }),
      );
    });

    it('throws when rate limited', async () => {
      rateLimiter = createMockRateLimiter(false);
      service = new SmtpService(connections, rateLimiter, createMockImapService());

      await expect(
        service.sendEmail('test', {
          to: ['recipient@example.com'],
          subject: 'Hello',
          body: 'World',
        }),
      ).rejects.toThrow('Rate limit exceeded');

      expect(transport.sendMail).not.toHaveBeenCalled();
    });

    it('includes CC and BCC when provided', async () => {
      await service.sendEmail('test', {
        to: ['a@example.com'],
        subject: 'Test',
        body: 'Body',
        cc: ['cc1@example.com', 'cc2@example.com'],
        bcc: ['bcc@example.com'],
      });

      expect(transport.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          cc: 'cc1@example.com, cc2@example.com',
          bcc: 'bcc@example.com',
        }),
      );
    });

    it('sends as HTML when html=true', async () => {
      await service.sendEmail('test', {
        to: ['a@example.com'],
        subject: 'HTML Test',
        body: '<h1>Hello</h1>',
        html: true,
      });

      const call = transport.sendMail.mock.calls[0][0];
      expect(call.html).toBe('<h1>Hello</h1>');
      expect(call.text).toBeUndefined();
    });

    it('attaches resolved files when attachments are provided', async () => {
      const tmp = await mkdtemp(join(tmpdir(), 'smtp-att-'));
      const file = join(tmp, 'quote.pdf');
      await writeFile(file, 'pdf-bytes');
      try {
        const result = await service.sendEmail('test', {
          to: ['a@example.com'],
          subject: 'With file',
          body: 'see attachment',
          attachments: [{ path: file }],
        });

        expect(result.status).toBe('sent');
        expect(transport.sendMail).toHaveBeenCalledWith(
          expect.objectContaining({
            attachments: [{ filename: 'quote.pdf', path: file }],
          }),
        );
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    });

    it('omits the attachments field when none are provided', async () => {
      await service.sendEmail('test', {
        to: ['a@example.com'],
        subject: 'No file',
        body: 'plain',
      });

      const call = transport.sendMail.mock.calls[0][0];
      expect(call.attachments).toBeUndefined();
    });
  });

  describe('replyToEmail attachments', () => {
    it('passes attachments through to sendMail', async () => {
      const tmp = await mkdtemp(join(tmpdir(), 'reply-att-'));
      const file = join(tmp, 'reply.pdf');
      await writeFile(file, 'x');
      try {
        await service.replyToEmail('test', {
          emailId: '123',
          mailbox: 'INBOX',
          body: 'ok',
          attachments: [{ path: file }],
        });

        expect(transport.sendMail).toHaveBeenCalledWith(
          expect.objectContaining({
            attachments: [{ filename: 'reply.pdf', path: file }],
          }),
        );
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    });
  });

  describe('forwardEmail attachments', () => {
    it('passes attachments through to sendMail', async () => {
      const tmp = await mkdtemp(join(tmpdir(), 'fwd-att-'));
      const file = join(tmp, 'fwd.pdf');
      await writeFile(file, 'x');
      try {
        await service.forwardEmail('test', {
          emailId: '123',
          mailbox: 'INBOX',
          to: ['dest@example.com'],
          attachments: [{ path: file }],
        });

        expect(transport.sendMail).toHaveBeenCalledWith(
          expect.objectContaining({
            attachments: [{ filename: 'fwd.pdf', path: file }],
          }),
        );
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    });
  });
});
