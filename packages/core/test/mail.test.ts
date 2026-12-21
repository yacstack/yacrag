import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createMailer, loadConfig, mailAddressOf, testConfig } from '../src/index.ts';

/** A minimal SMTP server that offers no encryption and records what it is told. */
async function smtp(): Promise<{ port: number; lines: string[]; server: Server }> {
  const lines: string[] = [];
  const server = createServer((socket) => {
    let data = false;
    let rest = '';
    socket.write('220 test\r\n');
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      const parts = (rest + chunk.toString()).split('\r\n');
      rest = parts.pop()!;
      for (const line of parts) {
        lines.push(line);
        if (data) {
          if (line === '.') {
            data = false;
            socket.write('250 ok\r\n');
          }
        } else if (/^EHLO/.test(line)) socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (line === 'STARTTLS') socket.write('502 not supported\r\n');
        else if (/^AUTH/.test(line)) socket.write('235 ok\r\n');
        else if (line === 'DATA') {
          data = true;
          socket.write('354 go\r\n');
        } else if (line === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { port: (server.address() as AddressInfo).port, lines, server };
}

const mail = { to: 'anna@example.org', subject: 'Grüße', text: 'Hallo', html: '<p>Hallo</p>' };
let running: Server | null = null;
afterEach(() => running?.close());

const mailerFor = (port: number, env: Record<string, string>) =>
  createMailer(
    testConfig({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), MAIL_FROM: 'yacRag <noreply@example.com>', ...env }),
  );

describe('mailer', () => {
  it('is off without SMTP_HOST', async () => {
    const m = createMailer(testConfig());
    expect(m.available).toBe(false);
    await expect(m.send(mail)).rejects.toThrow();
  });

  it('sends with sender, recipient and both formats', async () => {
    const s = await smtp();
    running = s.server;
    await mailerFor(s.port, { SMTP_SECURITY: 'none' }).send(mail);
    const all = s.lines.join('\n');
    expect(all).toContain('MAIL FROM:<noreply@example.com>');
    expect(all).toContain('RCPT TO:<anna@example.org>');
    expect(all).toContain('text/plain');
    expect(all).toContain('text/html');
  });

  it('starttls: a server without encryption gets neither the mail nor the password', async () => {
    const s = await smtp();
    running = s.server;
    const m = mailerFor(s.port, { SMTP_USER: 'mailer', SMTP_PASSWORD: 'smtp-pass-for-test' });
    await expect(m.send(mail)).rejects.toThrow();
    expect(s.lines.some((l) => /^(AUTH|MAIL|DATA)/.test(l))).toBe(false);
  });
});

describe('mail settings', () => {
  const problems = (env: Record<string, string>) => {
    try {
      testConfig(env);
      return '';
    } catch (e) {
      return (e as Error).message;
    }
  };
  const smtpEnv = { SMTP_HOST: 'mail.example.com', MAIL_FROM: 'noreply@example.com' };

  it('are checked at start', () => {
    expect(problems(smtpEnv)).toBe('');
    expect(problems({ SMTP_HOST: 'mail.example.com' })).toContain('MAIL_FROM');
    expect(problems({ ...smtpEnv, MAIL_FROM: 'nobody' })).toContain('MAIL_FROM');
    expect(problems({ ...smtpEnv, SMTP_USER: 'x' })).toContain('SMTP_PASSWORD');
    expect(problems({ SIGNUP_EMAIL_DOMAINS: 'example.com' })).toMatch(/LOCAL_ACCOUNTS[\s\S]*SMTP_HOST/);
    expect(problems({ ...smtpEnv, LOCAL_ACCOUNTS: 'true', SIGNUP_EMAIL_DOMAINS: '*' })).toContain('not a domain');
    expect(
      problems({
        ...smtpEnv,
        SMTP_USER: 'x',
        SMTP_PASSWORD: 'y',
        SMTP_SECURITY: 'none',
        APP_STAGE: 'staging',
        EMBEDDING_PROVIDER: 'openai',
      }),
    ).toContain('unencrypted');
  });

  it('SIGNUP_EMAIL_DOMAINS takes a list', () => {
    const c = testConfig({ ...smtpEnv, LOCAL_ACCOUNTS: 'true', SIGNUP_EMAIL_DOMAINS: '@Example.com, example.org' });
    expect(c.SIGNUP_EMAIL_DOMAINS).toEqual(['example.com', 'example.org']);
  });

  it('local accounts alone are no way in: somebody has to invite the first person', () => {
    expect(() => loadConfig({ ...process.env, LOCAL_ACCOUNTS: 'true', ADMIN_USER: '', ADMIN_PASSWORD: '' })).toThrow();
  });

  it('reads the address of the sender', () => {
    expect(mailAddressOf('yacRag <noreply@example.com>')).toBe('noreply@example.com');
    expect(mailAddressOf('noreply@example.com')).toBe('noreply@example.com');
    expect(mailAddressOf('yacRag <a@example.com>\r\nBcc: b@example.com')).toBeNull();
  });
});
