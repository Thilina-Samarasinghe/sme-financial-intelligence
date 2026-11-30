import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DashboardSummary, Kpi } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { AppError } from '../common/app-error';
import { todayIn } from '../common/format';
import { ENV, type Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { DashboardService } from '../reports/dashboard.service';
import { type Email, MailerService } from './mailer.service';

export const MONTHLY_REPORT = 'monthly_report';
export const TEST_REPORT = 'test_report';

interface Recipient {
  userId: string;
  email: string;
  fullName: string;
}

interface ReportExtras {
  openAlerts: { critical: number; warning: number; info: number; top: string[] };
  health: { score: number; grade: string } | null;
  lowest: { date: string; p50: string } | null;
}

export const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const fmt = (amount: string | null, currency: string) =>
  amount === null
    ? '—'
    : `${currency} ${Number(amount).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const monthName = (ym: string) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

const prevMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

function change(k: Kpi): string {
  if (k.changePct === null) return '';
  const n = Number(k.changePct);
  return `${n > 0 ? '▲' : n < 0 ? '▼' : '■'} ${Math.abs(n).toFixed(1)}% vs previous month`;
}

/**
 * The monthly report email: last month's results, today's position and what needs
 * attention. Sent to owners and accountants who have not opted out, once per
 * business, member and month (email_deliveries unique key).
 */
@Injectable()
export class ReportEmailService {
  private readonly logger = new Logger(ReportEmailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: DashboardService,
    private readonly mailer: MailerService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** The month a report is about: the last complete month in the business's timezone. */
  static reportMonth(timezone: string, today = todayIn(timezone)): string {
    return prevMonth(today.slice(0, 7));
  }

  async compose(businessId: string, month: string, recipient: Recipient): Promise<Email> {
    const b = await this.prisma.business.findUniqueOrThrow({ where: { id: businessId } });
    const c = b.baseCurrency;
    const [d, extras] = await Promise.all([
      this.dashboard.summary({ businessId, currency: c, timezone: b.timezone }, month),
      this.extras(businessId),
    ]);
    return render(
      b.name,
      month,
      d,
      extras,
      recipient,
      `${this.env.WEB_ORIGIN}/app/${businessId}`,
      c,
    );
  }

  /** Sends the monthly report to every opted-in owner/accountant. Safe to run repeatedly. */
  async sendMonthly(businessId: string, month: string) {
    const recipients = await this.prisma.businessMember.findMany({
      where: {
        businessId,
        reportEmails: true,
        role: { in: ['OWNER', 'ACCOUNTANT'] },
        business: { isDemo: false },
      },
      include: { user: { select: { id: true, email: true, fullName: true } } },
    });
    const done = new Set(
      (
        await this.prisma.emailDelivery.findMany({
          where: { businessId, kind: MONTHLY_REPORT, period: month, status: 'SENT' },
          select: { userId: true },
        })
      ).map((r) => r.userId),
    );
    let sent = 0;
    let skipped = 0;
    for (const m of recipients) {
      if (done.has(m.userId)) {
        skipped++;
        continue;
      }
      const ok = await this.deliver(businessId, MONTHLY_REPORT, month, month, {
        userId: m.user.id,
        email: m.user.email,
        fullName: m.user.fullName,
      });
      if (ok) sent++;
    }
    return { month, recipients: recipients.length, sent, skipped };
  }

  /** "Email me a sample": the latest complete month, to the requesting user only. */
  async sendTest(businessId: string, userId: string) {
    const [b, user] = await Promise.all([
      this.prisma.business.findUniqueOrThrow({
        where: { id: businessId },
        select: { timezone: true },
      }),
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { id: true, email: true, fullName: true },
      }),
    ]);
    const month = ReportEmailService.reportMonth(b.timezone);
    const ok = await this.deliver(businessId, TEST_REPORT, new Date().toISOString(), month, {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
    });
    if (!ok)
      throw new AppError(502, 'EMAIL_FAILED', 'The email could not be sent; see the server log');
    return { month, to: user.email };
  }

  private async deliver(
    businessId: string,
    kind: string,
    period: string,
    month: string,
    r: Recipient,
  ) {
    const email = await this.compose(businessId, month, r);
    const base = {
      businessId,
      userId: r.userId,
      kind,
      period,
      to: r.email,
      subject: email.subject,
    };
    try {
      const { messageId } = await this.mailer.send({ ...email, to: r.email });
      await this.record({ ...base, status: 'SENT', messageId, error: null });
      return true;
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).slice(0, 1000);
      this.logger.error(`Email ${kind} ${period} to ${r.email} failed: ${error}`);
      await this.record({ ...base, status: 'FAILED', messageId: null, error });
      return false;
    }
  }

  private record(data: Prisma.EmailDeliveryUncheckedCreateInput) {
    const { businessId, kind, period, userId } = data;
    return this.prisma.emailDelivery.upsert({
      where: { businessId_kind_period_userId: { businessId, kind, period, userId } },
      create: data,
      update: {
        status: data.status,
        messageId: data.messageId,
        error: data.error,
        subject: data.subject,
      },
    });
  }

  private async extras(businessId: string): Promise<ReportExtras> {
    const [counts, top, health, forecast] = await Promise.all([
      this.prisma.alert.groupBy({
        by: ['severity'],
        where: { businessId, status: 'OPEN' },
        _count: { _all: true },
      }),
      this.prisma.alert.findMany({
        where: { businessId, status: 'OPEN' },
        orderBy: [{ severity: 'asc' }, { createdAt: 'desc' }],
        take: 3,
        select: { title: true, message: true },
      }),
      this.prisma.healthScore.findFirst({ where: { businessId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.financialForecast.findFirst({
        where: { businessId },
        orderBy: { createdAt: 'desc' },
        select: { result: true },
      }),
    ]);
    const by = Object.fromEntries(counts.map((x) => [x.severity, x._count._all])) as Record<
      string,
      number
    >;
    const lowest =
      (forecast?.result as { lowest?: { date: string; p50: string } } | undefined)?.lowest ?? null;
    return {
      openAlerts: {
        critical: by.critical ?? 0,
        warning: by.warning ?? 0,
        info: by.info ?? 0,
        top: top.map((a) => `${a.title}: ${a.message}`),
      },
      health: health ? { score: health.score, grade: health.grade } : null,
      lowest: lowest ? { date: lowest.date, p50: lowest.p50 } : null,
    };
  }
}

function render(
  businessName: string,
  month: string,
  d: DashboardSummary,
  x: ReportExtras,
  r: Recipient,
  link: string,
  c: string,
): Email {
  const name = escapeHtml(businessName);
  const title = `${businessName}: ${monthName(month)} report`;
  const rows: Array<[string, string, string]> = [
    ['Revenue', fmt(d.kpis.revenue.value, c), change(d.kpis.revenue)],
    ['Expenses', fmt(d.kpis.expenses.value, c), change(d.kpis.expenses)],
    ['Net profit', fmt(d.kpis.netProfit.value, c), change(d.kpis.netProfit)],
  ];
  const position: Array<[string, string]> = [
    [`Cash and bank (${d.position.asOf})`, fmt(d.position.cash, c)],
    [
      'Owed by customers',
      `${fmt(d.position.receivables, c)} (overdue ${fmt(d.position.receivablesOverdue, c)})`,
    ],
    [
      'Owed to suppliers',
      `${fmt(d.position.payables, c)} (due in 30 days ${fmt(d.position.payablesDueNext30Days, c)})`,
    ],
  ];
  if (x.lowest)
    position.push([
      'Forecast lowest cash (next 90 days)',
      `${fmt(x.lowest.p50, c)} on ${x.lowest.date}`,
    ]);
  if (x.health) position.push(['Health score', `${x.health.score}/100 (${x.health.grade})`]);
  const alertCount = x.openAlerts.critical + x.openAlerts.warning + x.openAlerts.info;
  const attention = [
    ...d.overdueInvoices
      .slice(0, 5)
      .map(
        (i) =>
          `Invoice ${i.number ?? ''} from ${i.customer}: ${fmt(i.balance, c)}, ${i.daysOverdue} days overdue`,
      ),
    ...x.openAlerts.top,
  ];

  const td = 'padding:6px 0;border-bottom:1px solid #e7e7e7';
  const html = `<!doctype html><html><body style="margin:0;background:#f9f9f9;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#191919">
<div style="max-width:560px;margin:0 auto;padding:24px">
<p style="color:#1b64be;font-size:12px;letter-spacing:.05em;text-transform:uppercase;margin:0">FinSight SME</p>
<h1 style="font-size:20px;margin:4px 0 2px">${name}</h1>
<p style="color:#666;margin:0 0 20px">${escapeHtml(monthName(month))} report for ${escapeHtml(r.fullName)}</p>
<div style="background:#fff;border:1px solid #e7e7e7;border-radius:12px;padding:16px 20px;margin-bottom:16px">
<h2 style="font-size:14px;margin:0 0 8px">Results for ${escapeHtml(monthName(month))}</h2>
<table style="width:100%;border-collapse:collapse;font-size:14px">${rows
    .map(
      ([k, v, ch]) =>
        `<tr><td style="${td}">${k}</td><td style="${td};text-align:right"><strong>${escapeHtml(v)}</strong><br><span style="color:#666;font-size:12px">${escapeHtml(ch)}</span></td></tr>`,
    )
    .join('')}</table></div>
<div style="background:#fff;border:1px solid #e7e7e7;border-radius:12px;padding:16px 20px;margin-bottom:16px">
<h2 style="font-size:14px;margin:0 0 8px">Position today</h2>
<table style="width:100%;border-collapse:collapse;font-size:14px">${position
    .map(
      ([k, v]) =>
        `<tr><td style="${td}">${escapeHtml(k)}</td><td style="${td};text-align:right">${escapeHtml(v)}</td></tr>`,
    )
    .join('')}</table></div>
<div style="background:#fff;border:1px solid #e7e7e7;border-radius:12px;padding:16px 20px;margin-bottom:16px">
<h2 style="font-size:14px;margin:0 0 8px">Needs attention${alertCount ? ` (${alertCount} open alert${alertCount === 1 ? '' : 's'})` : ''}</h2>
${attention.length ? `<ul style="padding-left:18px;margin:0;font-size:14px">${attention.map((a) => `<li style="margin:4px 0">${escapeHtml(a)}</li>`).join('')}</ul>` : '<p style="margin:0;font-size:14px;color:#666">Nothing overdue and no open alerts.</p>'}
</div>
<p><a href="${escapeHtml(link)}" style="display:inline-block;background:#1b64be;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;font-size:14px">Open FinSight</a></p>
<p style="color:#666;font-size:12px">You receive this as an owner or accountant of ${name}. Turn it off under Settings in FinSight.</p>
</div></body></html>`;

  const text = [
    `FinSight SME: ${businessName}`,
    `${monthName(month)} report for ${r.fullName}`,
    '',
    `RESULTS FOR ${monthName(month).toUpperCase()}`,
    ...rows.map(([k, v, ch]) => `${k}: ${v}${ch ? ` (${ch})` : ''}`),
    '',
    'POSITION TODAY',
    ...position.map(([k, v]) => `${k}: ${v}`),
    '',
    'NEEDS ATTENTION',
    ...(attention.length
      ? attention.map((a) => `- ${a}`)
      : ['Nothing overdue and no open alerts.']),
    '',
    `Open FinSight: ${link}`,
    `Turn these emails off under Settings in FinSight.`,
  ].join('\n');

  return { to: r.email, subject: title, html, text };
}
