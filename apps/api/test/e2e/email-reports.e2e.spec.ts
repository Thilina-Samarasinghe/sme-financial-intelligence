/**
 * Monthly report emails: content from the real ledger, HTML escaping, who
 * receives them (owners/accountants who did not opt out), idempotency across
 * re-runs, the test-send endpoint and the job-queue path. Emails go to the
 * file outbox (no SMTP in tests), which is what is inspected here.
 */
import { addDays } from '@finsight/shared';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { todayIn } from '../../src/common/format';
import { MailerService } from '../../src/email/mailer.service';
import { ReportEmailService } from '../../src/email/report-email.service';
import { JobsService } from '../../src/jobs/jobs.service';
import {
  createBusiness,
  createTestApp,
  entry,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/app';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('report emails (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let accountant: TestUser;
  let viewer: TestUser;
  let optedOut: TestUser;
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  let outbox: string;
  const month = ReportEmailService.reportMonth('Asia/Colombo');
  const url = (p: string) => `/api/v1/businesses/${biz.id}${p}`;

  const mails = async (to: string) => {
    const files = (await readdir(outbox).catch(() => [] as string[])).filter((f) =>
      f.includes(to.replace(/[^a-z0-9@._-]/gi, '_')),
    );
    return Promise.all(files.map((f) => readFile(join(outbox, f), 'utf8')));
  };
  /** Quoted-printable soft line breaks and =3D etc. make raw .eml hard to search: decode them. */
  const decoded = (eml: string) =>
    eml
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

  beforeAll(async () => {
    t = await createTestApp();
    outbox = t.app.get(MailerService).outboxDir;
    owner = await registerUser(t.http, 'Owner Perera');
    biz = await createBusiness(t.http, owner, { name: 'Cafe <b>Bold</b> & Co' });
    const add = async (name: string, role: string) => {
      const u = await registerUser(t.http, name);
      await t.http.post(url('/members')).set(owner.auth).send({ email: u.email, role }).expect(201);
      return u;
    };
    accountant = await add('Accountant Silva', 'ACCOUNTANT');
    viewer = await add('Viewer Fernando', 'VIEWER');
    optedOut = await add('Busy Accountant', 'ACCOUNTANT');
    await t.http
      .patch(url('/me/preferences'))
      .set(optedOut.auth)
      .send({ reportEmails: false })
      .expect(200);

    const a = biz.accounts;
    const mid = `${month}-15`;
    const post = (e: object) =>
      t.http.post(url('/journal-entries')).set(owner.auth).send(e).expect(201);
    await post(
      entry(
        addDays(mid, -40),
        [
          [a['1100']!, '1000000.00', '0'],
          [a['3000']!, '0', '1000000.00'],
        ],
        'Capital',
      ),
    );
    await post(
      entry(
        mid,
        [
          [a['1000']!, '250000.00', '0'],
          [a['4000']!, '0', '250000.00'],
        ],
        'Sales',
      ),
    );
    await post(
      entry(
        mid,
        [
          [a['6100']!, '100000.00', '0'],
          [a['1100']!, '0', '100000.00'],
        ],
        'Rent',
      ),
    );
  });

  afterAll(() => t.close());

  it('reports preferences per member', async () => {
    expect((await t.http.get(url('/me/preferences')).set(owner.auth).expect(200)).body).toEqual({
      reportEmails: true,
      receivesReports: true,
    });
    expect((await t.http.get(url('/me/preferences')).set(viewer.auth).expect(200)).body).toEqual({
      reportEmails: true,
      receivesReports: false,
    });
    expect(
      (await t.http.get(url('/me/preferences')).set(optedOut.auth).expect(200)).body,
    ).toMatchObject({ reportEmails: false });
  });

  it("sends last month's report to opted-in owners and accountants, with escaped names and real numbers", async () => {
    const res = await t.app.get(ReportEmailService).sendMonthly(biz.id, month);
    expect(res).toEqual({ month, recipients: 2, sent: 2, skipped: 0 });

    const [mail] = await mails(owner.email);
    expect(mail).toBeDefined();
    const body = decoded(mail!);
    expect(body).toContain('Subject: Cafe <b>Bold</b> & Co:');
    expect(body).toContain('Cafe &lt;b&gt;Bold&lt;/b&gt; &amp; Co'); // HTML part is escaped
    expect(body).not.toContain('<h1 style="font-size:20px;margin:4px 0 2px">Cafe <b>');
    expect(body).toContain('Revenue: LKR 250,000.00');
    expect(body).toContain('Net profit: LKR 150,000.00');
    expect(body).toContain(`/app/${biz.id}`);
    expect(await mails(accountant.email)).toHaveLength(1);
    expect(await mails(viewer.email)).toHaveLength(0);
    expect(await mails(optedOut.email)).toHaveLength(0);
  });

  it('never sends the same month twice', async () => {
    const res = await t.app.get(ReportEmailService).sendMonthly(biz.id, month);
    expect(res).toMatchObject({ sent: 0, skipped: 2 });
    expect(await mails(owner.email)).toHaveLength(1);
    const rows = await t.prisma.emailDelivery.findMany({
      where: { businessId: biz.id, kind: 'monthly_report' },
    });
    expect(rows.map((r) => r.status)).toEqual(['SENT', 'SENT']);
  });

  it('runs through the job queue', async () => {
    const jobs = t.app.get(JobsService);
    const next = addDays(`${month}-01`, -1).slice(0, 7); // an earlier month, not sent yet
    const job = await jobs.enqueue('monthly_report', biz.id, { month: next });
    await jobs.runPending();
    const row = await t.prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe('SUCCEEDED');
    expect(row.result).toMatchObject({ month: next, sent: 2 });
  });

  it('lets a member email themselves a sample, and only themselves', async () => {
    const before = (await mails(viewer.email)).length;
    const res = (await t.http.post(url('/reports/email-test')).set(viewer.auth).expect(200))
      .body as Json;
    expect(res).toEqual({ month, to: viewer.email });
    expect(await mails(viewer.email)).toHaveLength(before + 1);
    expect(todayIn('Asia/Colombo').slice(0, 7)).not.toBe(month); // always the last complete month
  });
});
