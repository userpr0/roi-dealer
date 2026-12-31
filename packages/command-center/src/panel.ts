import {
  AI_BUDGET_LIMITS,
  experimentDay,
  isBusinessDay,
  metricReached,
  metricValue,
  STAGE_GOAL,
  toTimestamp,
  unitEconomics,
  type Actor,
  type CalendarDay,
  type CompanyStatus,
  type Timestamp,
} from '@roi-dealer/domain';
import type { CycleCounts, Database, OutreachNumbers } from '@roi-dealer/database';
import { monthReport, type EconomicsReport } from '@roi-dealer/economics';
import { verifyInitData, type InitDataRejection } from '@roi-dealer/telegram';
import { decidableRequests } from './approvals.js';
import { COST_LABELS } from './economics.js';
import {
  activeExperimentViews,
  EXPERIMENT_STATUS_LABELS,
  METHOD_LABELS,
  metricText,
} from './experiments.js';
import { loadAutomationControl } from './kill-switch.js';
import { reviewCount } from './opportunity-cards.js';
import { waitText } from './outreach-marks.js';
import {
  alarmName,
  bookingLines,
  CUT_TITLES,
  cutLabel,
  introVariantLabel,
  lettersSent,
  outreachReport,
  sharePercent,
  type MailboxToday,
  type OutreachReport,
} from './outreach-report.js';
import { panelSystem, type PanelSystem } from './panel-system.js';
import { panelTeam, type PanelTeamItem } from './panel-team.js';
import { STATS_DAYS } from './stats.js';

/*
 * The Mini App's data (PHASE 13, ADR-0008; pages of ADR-0033): a read-only snapshot of the panel
 * for the owner — the same numbers and labels as in the bot, from the database (§7.3) — and the
 * check of the Telegram signature that guards it. Money is in cents (USD) and AI in micro-USD, as
 * stored. Companies and clients appear only as counts: no codes, names, sites or addresses.
 */

const DAY_MS = 86_400_000;
/** Rows of one cut of the letters. */
const MAX_CUT_ROWS = 12;

const COMPANY_COUNTS: Readonly<Record<CompanyStatus, string>> = {
  found: 'Найдены',
  checked: 'Проверены',
  queued: 'В очереди',
  contacted: 'Написали им',
  replied: 'Ответили',
  won: 'Стали клиентами',
  lost: 'Отказались',
  do_not_contact: 'Больше не писать',
};

export interface PanelCycle {
  readonly evidence: number;
  readonly signals: number;
  readonly pains: number;
  readonly painsValidated: number;
  readonly opportunities: number;
  readonly opportunitiesUnderReview: number;
  readonly opportunitiesInWork: number;
  readonly hypotheses: number;
  readonly experimentsStarted: number;
  readonly experimentsCompleted: number;
  readonly customers: number;
  readonly revenueCents: number;
}

/** Letters, answers and deals of a period, over all sellers. */
export interface PanelLetterNumbers {
  /** Letters of the chains, all steps. */
  readonly letters: number;
  readonly first: number;
  readonly second: number;
  readonly third: number;
  /** Our answers to clients. */
  readonly answers: number;
  /** Companies. */
  readonly replied: number;
  readonly interested: number;
  readonly deals: number;
  readonly returned: number;
  readonly complaints: number;
}

export interface PanelLetters {
  /** The clients' day, `YYYY-MM-DD`, and whether they work on it. */
  readonly day: CalendarDay;
  readonly workingDay: boolean;
  readonly sentToday: number;
  /** What the working mailboxes may send today. */
  readonly capToday: number;
  /** Drafts in the owner's own queue for today. */
  readonly drafts: number;
  readonly waiting: { readonly count: number; readonly longest?: string | undefined };
  /** The length of `week`. */
  readonly days: number;
  readonly week: PanelLetterNumbers;
  readonly all: PanelLetterNumbers;
  readonly companies: readonly { readonly label: string; readonly count: number }[];
  readonly mailboxes: readonly MailboxToday[];
  /** Companies written to and what came of it, by niche, area, version, mailbox and seller. */
  readonly cuts: readonly {
    readonly title: string;
    readonly rows: readonly {
      readonly label: string;
      readonly written: number;
      readonly replied: number;
      readonly interested: number;
      readonly deals: number;
    }[];
  }[];
  readonly alarms: readonly string[];
  /** The test of the two reasons to write (D-100), line by line. */
  readonly booking: readonly string[];
  readonly prices: readonly {
    readonly label: string;
    readonly written: number;
    readonly deals: number;
    readonly moneyCents: number;
  }[];
}

export interface PanelSnapshot {
  readonly generatedAt: string;
  /** Net profit a day this month against the goal of the stage (D-069). */
  readonly goal: {
    readonly stage: number;
    readonly perDayCents: number;
    readonly targetPerDayCents: number;
    /** Payments less refunds and every cost, since the first day of the month. */
    readonly netCents: number;
    readonly days: number;
  };
  readonly letters: PanelLetters;
  /** Whose cards the panel shows; a card comes from `panelCard`. */
  readonly team: readonly PanelTeamItem[];
  readonly system: PanelSystem;
  readonly killSwitch: { readonly running: boolean; readonly reason?: string | undefined };
  readonly decisions: { readonly requests: number; readonly opportunities: number };
  readonly economics: {
    readonly month: string;
    readonly totalCostsCents: number;
    readonly budgets: readonly {
      readonly label: string;
      readonly spentCents: number;
      readonly limitCents: number;
      readonly state: string;
    }[];
    /** Spent this month without a monthly limit of its own. */
    readonly otherCosts: readonly { readonly label: string; readonly spentCents: number }[];
    readonly aiTodayMicroUsd: number;
    readonly aiAllowanceMicroUsd: number;
    readonly aiMonthMicroUsd: number;
    readonly aiMonthLimitMicroUsd: number;
    readonly tests: {
      readonly active: number;
      readonly approvedCents: number;
      readonly spentCents: number;
    };
    readonly paymentsCents: number;
    readonly preordersCents: number;
    readonly refundsCents: number;
    readonly customers: number;
    readonly roiPercent?: number | undefined;
    readonly costPerTestedHypothesisCents?: number | undefined;
  };
  readonly experiments: readonly {
    readonly number: number;
    readonly title: string;
    readonly method: string;
    readonly status: string;
    readonly day?: number | undefined;
    readonly days: number;
    readonly overdue: boolean;
    readonly metric: string;
    readonly value?: number | undefined;
    readonly reached: boolean;
    readonly spentCents: number;
    readonly budgetCents: number;
    readonly stopLossCents: number;
    readonly revenueCents: number;
    readonly customers: number;
    readonly roiPercent?: number | undefined;
  }[];
  readonly stats: {
    readonly days: number;
    readonly recent: PanelCycle;
    readonly allTime: PanelCycle;
    readonly decisionLatencyDays?: number | undefined;
    readonly newKnowledge: number;
  };
}

function cycle(counts: CycleCounts): PanelCycle {
  const { revenue, ...rest } = counts;
  return { ...rest, revenueCents: revenue.amountCents };
}

function letterNumbers(numbers: OutreachNumbers): PanelLetterNumbers {
  const { sent, ...rest } = numbers;
  return {
    letters: lettersSent(numbers),
    first: sent[0],
    second: sent[1],
    third: sent[2],
    answers: rest.answers,
    replied: rest.replied,
    interested: rest.interested,
    deals: rest.deals,
    returned: rest.returned,
    complaints: rest.complaints,
  };
}

function lettersPage(report: OutreachReport, drafts: number): PanelLetters {
  const working = report.mailboxes.filter((mailbox) => mailbox.active);
  const longest = report.waiting[0]?.minutes;
  return {
    day: report.today,
    workingDay: isBusinessDay(report.today),
    sentToday: report.mailboxes.reduce((sum, mailbox) => sum + mailbox.sentToday, 0),
    capToday: working.reduce((sum, mailbox) => sum + mailbox.cap, 0),
    drafts,
    waiting: {
      count: report.waiting.length,
      ...(longest === undefined ? {} : { longest: waitText(longest) }),
    },
    days: report.days,
    week: letterNumbers(report.week),
    all: letterNumbers(report.all),
    companies: report.companies.map((item) => ({
      label: COMPANY_COUNTS[item.status],
      count: item.count,
    })),
    mailboxes: report.mailboxes,
    cuts: (['niche', 'area', 'template', 'mailbox', 'seller'] as const).flatMap((cut) => {
      const rows = report.cuts.filter((row) => row.cut === cut);
      if (rows.length === 0) return [];
      return [
        {
          title: CUT_TITLES[cut],
          rows: rows.slice(0, MAX_CUT_ROWS).map((row) => ({
            label: cutLabel(row),
            written: row.written,
            replied: row.replied,
            interested: row.interested,
            deals: row.deals,
          })),
        },
      ];
    }),
    alarms: report.alarms.map(
      (alarm) =>
        `Мало ответов: ${alarmName(alarm)} — ${sharePercent(alarm.replied, alarm.finished)} из ${String(alarm.finished)}`,
    ),
    booking: bookingLines(report.reasons.booking, report.reasons.usual).slice(1),
    prices: report.prices.map((row) => ({
      label: introVariantLabel(row.variant),
      written: row.written,
      deals: row.deals,
      moneyCents: row.moneyCents,
    })),
  };
}

/** Net profit a day this month against the goal of the stage (D-069). */
export function stageGoal(month: EconomicsReport, at: Timestamp): PanelSnapshot['goal'] {
  const netCents =
    month.revenue.payments.amountCents - month.refunds.amountCents - month.totalCosts.amountCents;
  const days = Number(at.slice(8, 10));
  return {
    stage: STAGE_GOAL.stage,
    perDayCents: Math.round(netCents / days),
    targetPerDayCents: STAGE_GOAL.perDay.amountCents,
    netCents,
    days,
  };
}

/** The panel for the Mini App, read-only, from the database. */
export async function panelSnapshot(
  database: Database,
  owner: Actor,
  nowMs: number,
): Promise<PanelSnapshot> {
  const at = toTimestamp(new Date(nowMs));
  const period = {
    from: toTimestamp(new Date(nowMs - STATS_DAYS * DAY_MS)),
    to: toTimestamp(new Date(nowMs + 1)),
  };
  const [report, team, system] = await Promise.all([
    outreachReport(database, owner, nowMs),
    panelTeam(database, owner),
    panelSystem(database, nowMs),
  ]);
  const drafts = await database.outreach.waitingDrafts(owner, report.today, owner);
  const [control, requests, review, month, views, recent, allTime, latency, knowledge] =
    await Promise.all([
      loadAutomationControl(database.repositories),
      decidableRequests(database.repositories, at),
      reviewCount(database.repositories),
      monthReport(database, nowMs),
      activeExperimentViews(database),
      database.stats.cycle(period.from),
      database.stats.cycle(),
      database.stats.decisionLatencyDays(period),
      database.stats.newKnowledge(period),
    ]);
  const limited = new Set(month.budgets.map((line) => line.category));
  return {
    generatedAt: at,
    goal: stageGoal(month, at),
    letters: lettersPage(report, drafts),
    team,
    system,
    killSwitch: { running: control.status === 'running', reason: control.reason },
    decisions: { requests: requests.length, opportunities: review },
    economics: {
      month: month.month,
      totalCostsCents: month.totalCosts.amountCents,
      budgets: month.budgets.map((line) => ({
        label: COST_LABELS[line.category],
        spentCents: line.spent.amountCents,
        limitCents: line.limit.amountCents,
        state: line.state,
      })),
      otherCosts: [...month.costs]
        .filter(([category, amount]) => !limited.has(category) && amount.amountCents !== 0)
        .map(([category, amount]) => ({
          label: COST_LABELS[category],
          spentCents: amount.amountCents,
        })),
      aiTodayMicroUsd: month.ai.todayMicroUsd,
      aiAllowanceMicroUsd: month.ai.allowanceMicroUsd,
      aiMonthMicroUsd: month.ai.monthMicroUsd,
      aiMonthLimitMicroUsd: AI_BUDGET_LIMITS.monthlyMicroUsd,
      tests: {
        active: month.tests.active,
        approvedCents: month.tests.approved.amountCents,
        spentCents: month.tests.spent.amountCents,
      },
      paymentsCents: month.revenue.payments.amountCents,
      preordersCents: month.revenue.preorders.amountCents,
      refundsCents: month.refunds.amountCents,
      customers: month.revenue.customers,
      roiPercent: month.roiPercent,
      costPerTestedHypothesisCents: month.costPerTestedHypothesis?.amountCents,
    },
    experiments: views.map((view) => {
      const { experiment } = view;
      const metric = experiment.successMetric;
      const value = metricValue(metric, view.totals);
      const day = experimentDay(experiment, at);
      return {
        number: view.number,
        title: view.opportunity.title,
        method: METHOD_LABELS[view.hypothesis.validationMethod],
        status: EXPERIMENT_STATUS_LABELS[experiment.status],
        day: day?.day,
        days: experiment.buildBudget.maxCalendarDays,
        overdue: day?.overdue === true && experiment.status === 'running',
        metric: metricText(metric),
        value,
        reached: metricReached(metric, value),
        spentCents: view.spent.amountCents,
        budgetCents: experiment.testBudget.amountCents,
        stopLossCents: experiment.stopLoss.amountCents,
        revenueCents: view.money.payments.amountCents + view.money.preorders.amountCents,
        customers: view.money.customers,
        roiPercent: unitEconomics(view.money).roiPercent,
      };
    }),
    stats: {
      days: STATS_DAYS,
      recent: cycle(recent),
      allTime: cycle(allTime),
      decisionLatencyDays: latency,
      newKnowledge: knowledge,
    },
  };
}

export type PanelAccess =
  | { readonly status: 200; readonly actor: Actor }
  | { readonly status: 401; readonly reason: InitDataRejection }
  | { readonly status: 403; readonly userId: number };

/**
 * Who may read the panel: a fresh `initData` signed for this bot (ADR-0008) by the owner's
 * Telegram account. The header is `Authorization: tma <initData>`.
 */
export function authorizePanel(
  authorization: string | undefined,
  options: { readonly botToken: string; readonly ownerUserId: number; readonly nowMs: number },
): PanelAccess {
  const initData = authorization?.startsWith('tma ') === true ? authorization.slice(4) : undefined;
  const check = verifyInitData(initData, options.botToken, options.nowMs);
  if (!check.ok) return { status: 401, reason: check.reason };
  if (check.userId !== options.ownerUserId) return { status: 403, userId: check.userId };
  return { status: 200, actor: { type: 'owner', id: `telegram:${String(check.userId)}` } };
}
