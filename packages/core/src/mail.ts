import { createTransport } from 'nodemailer';
import type { Config } from './config.ts';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Outgoing mail. `available: false` = no `SMTP_HOST`; `send` then throws. */
export interface Mailer {
  readonly available: boolean;
  /** Hands the mail to the SMTP server; throws with the server's reason if it refuses. */
  send(mail: Mail): Promise<void>;
}

/** SMTP answers quickly or not at all: a person waits for the result of an invitation. */
const TIMEOUT_MS = 15_000;

export function createMailer(
  c: Pick<Config, 'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_SECURITY' | 'SMTP_USER' | 'SMTP_PASSWORD' | 'MAIL_FROM'>,
): Mailer {
  if (!c.SMTP_HOST)
    return {
      available: false,
      send: () => Promise.reject(new Error('SMTP_HOST is not set')),
    };
  const transport = createTransport({
    host: c.SMTP_HOST,
    port: c.SMTP_PORT,
    secure: c.SMTP_SECURITY === 'tls',
    // `starttls`: no mail (and no password) without encryption. `none`: never upgrade, e.g. Mailpit.
    requireTLS: c.SMTP_SECURITY === 'starttls',
    ignoreTLS: c.SMTP_SECURITY === 'none',
    ...(c.SMTP_USER ? { auth: { user: c.SMTP_USER, pass: c.SMTP_PASSWORD } } : {}),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    // Mails are built from strings only; never read files or URLs named in them.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return {
    available: true,
    async send(mail) {
      await transport.sendMail({
        from: c.MAIL_FROM,
        to: { name: '', address: mail.to },
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        headers: { 'Auto-Submitted': 'auto-generated' },
      });
    },
  };
}
