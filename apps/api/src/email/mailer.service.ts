import { Inject, Injectable, Logger } from '@nestjs/common';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createTransport, type Transporter } from 'nodemailer';
import { ENV, type Env } from '../config/env';

export interface Email {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Outgoing email. With SMTP_URL set it sends over SMTP; otherwise every message is
 * written to STORAGE_DIR/outbox as an .eml file (open it in any mail client). That
 * keeps development and tests free of Docker/Mailpit while exercising the same code.
 */
@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private readonly transport: Transporter;
  readonly outboxDir: string;

  constructor(@Inject(ENV) private readonly env: Env) {
    const storage = isAbsolute(env.STORAGE_DIR)
      ? env.STORAGE_DIR
      : join(process.cwd(), env.STORAGE_DIR);
    this.outboxDir = join(storage, 'outbox');
    this.transport = env.SMTP_URL
      ? createTransport(env.SMTP_URL)
      : createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  }

  async send(email: Email): Promise<{ messageId: string; file?: string }> {
    const info = (await this.transport.sendMail({ from: this.env.EMAIL_FROM, ...email })) as {
      messageId: string;
      message?: Buffer;
    };
    if (this.env.SMTP_URL || !info.message) return { messageId: info.messageId };
    await mkdir(this.outboxDir, { recursive: true });
    const safe = email.to.replace(/[^a-z0-9@._-]/gi, '_');
    const file = join(
      this.outboxDir,
      `${new Date().toISOString().replace(/[:.]/g, '-')}-${safe}.eml`,
    );
    await writeFile(file, info.message);
    this.logger.log(`Email to ${email.to} written to ${file}`);
    return { messageId: info.messageId, file };
  }
}
