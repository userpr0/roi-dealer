import { panelGate } from './gate';

/*
 * The panel as the api returns it — mirrors `PanelSnapshot` and `PanelCard` of
 * @roi-dealer/command-center (PHASE 13, ADR-0008; D-107). Money is in cents (USD), AI in
 * micro-USD. The Mini App only shows it: every decision stays a button in the bot. The page and
 * the api are published at slightly different moments, so the newer sections may be absent.
 */

export interface Cycle {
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

export type Tone = 'ok' | 'warning' | 'over';

export interface Budget {
  readonly label: string;
  readonly spentCents: number;
  readonly limitCents: number;
  readonly state: Tone;
}

export interface Test {
  readonly number: number;
  readonly title: string;
  readonly method: string;
  readonly status: string;
  readonly day?: number;
  readonly days: number;
  readonly overdue: boolean;
  readonly metric: string;
  readonly value?: number;
  readonly reached: boolean;
  readonly spentCents: number;
  readonly budgetCents: number;
  readonly stopLossCents: number;
  readonly revenueCents: number;
  readonly customers: number;
  readonly roiPercent?: number;
}

export interface LetterNumbers {
  readonly letters: number;
  readonly first: number;
  readonly second: number;
  readonly third: number;
  readonly answers: number;
  readonly replied: number;
  readonly interested: number;
  readonly deals: number;
  readonly returned: number;
  readonly complaints: number;
}

export interface CutRow {
  readonly label: string;
  readonly written: number;
  readonly replied: number;
  readonly interested: number;
  readonly deals: number;
}

export interface Letters {
  readonly day: string;
  readonly workingDay: boolean;
  readonly sentToday: number;
  readonly capToday: number;
  readonly drafts: number;
  readonly waiting: { readonly count: number; readonly longest?: string };
  readonly days: number;
  readonly week: LetterNumbers;
  readonly all: LetterNumbers;
  readonly companies: readonly { readonly label: string; readonly count: number }[];
  readonly mailboxes: readonly {
    readonly code: string;
    readonly active: boolean;
    readonly pause?: string;
    readonly sentToday: number;
    readonly cap: number;
  }[];
  readonly cuts: readonly { readonly title: string; readonly rows: readonly CutRow[] }[];
  readonly alarms: readonly string[];
  readonly booking: readonly string[];
  readonly prices: readonly {
    readonly label: string;
    readonly written: number;
    readonly deals: number;
    readonly moneyCents: number;
  }[];
}

export interface TeamItem {
  readonly code: string;
  readonly name: string;
  readonly role: string;
  readonly active: boolean;
  readonly state?: string;
}

export interface AiTask {
  readonly task: string;
  readonly title: string;
  readonly department: string;
  readonly when: string;
  readonly why: string;
  readonly check: string;
  readonly calls: number;
  readonly failed: number;
  readonly costMicroUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly model?: string;
  readonly version?: number;
  readonly quality?: number;
}

export interface System {
  readonly services: readonly {
    readonly name: string;
    readonly state: 'ok' | 'silent' | 'absent';
    readonly seenAt?: string;
    readonly version?: string;
  }[];
  readonly incidents: readonly { readonly text: string; readonly since: string }[];
  readonly modules: {
    readonly total: number;
    readonly problems: readonly {
      readonly name: string;
      /** `off` — switched off by the owner; the other two need a look. */
      readonly state: 'off' | 'fused' | 'failed';
      readonly text: string;
    }[];
  };
  readonly connections: readonly {
    readonly name: string;
    readonly use: string;
    readonly state: 'on' | 'off' | 'unknown';
    readonly usedAt?: string;
  }[];
  readonly aiTasks: readonly AiTask[];
}

export interface Panel {
  readonly generatedAt: string;
  readonly goal?: {
    readonly stage: number;
    readonly perDayCents: number;
    readonly targetPerDayCents: number;
    readonly netCents: number;
    readonly days: number;
  };
  readonly letters?: Letters;
  readonly team?: readonly TeamItem[];
  readonly system?: System;
  readonly killSwitch: { readonly running: boolean; readonly reason?: string };
  readonly decisions: { readonly requests: number; readonly opportunities: number };
  readonly economics: {
    readonly month: string;
    readonly totalCostsCents: number;
    readonly budgets: readonly Budget[];
    readonly otherCosts?: readonly { readonly label: string; readonly spentCents: number }[];
    readonly aiTodayMicroUsd: number;
    readonly aiAllowanceMicroUsd: number;
    readonly aiMonthMicroUsd?: number;
    readonly aiMonthLimitMicroUsd?: number;
    readonly tests: {
      readonly active: number;
      readonly approvedCents: number;
      readonly spentCents: number;
    };
    readonly paymentsCents: number;
    readonly preordersCents: number;
    readonly refundsCents: number;
    readonly customers: number;
    readonly roiPercent?: number;
    readonly costPerTestedHypothesisCents?: number;
  };
  readonly experiments: readonly Test[];
  readonly stats: {
    readonly days: number;
    readonly recent: Cycle;
    readonly allTime: Cycle;
    readonly decisionLatencyDays?: number;
    readonly newKnowledge: number;
  };
}

// ---------------------------------------------------------------- the card of a participant

export type Level = 'good' | 'fair' | 'weak' | 'bad';
export type Step = 'day' | 'week' | 'month';
export type Period = '7d' | '30d' | 'month' | 'all' | 'custom';

export interface Bucket {
  readonly from: string;
  readonly to: string;
  readonly letters: number;
  readonly plan: number;
  readonly replied: number;
  readonly deals: number;
  readonly moneyCents: number;
}

export interface Change {
  readonly key: 'letters' | 'replied' | 'interested' | 'deals' | 'money';
  readonly before: number;
  readonly after: number;
  readonly direction: 'up' | 'down' | 'flat';
}

export interface Card extends TeamItem {
  readonly today: string;
  readonly workingDay: boolean;
  readonly startedOn?: string;
  readonly trial?: {
    readonly day: number;
    readonly nextCheck?: { readonly day: number; readonly on: string };
  };
  readonly progress: readonly {
    readonly step: Step;
    readonly from: string;
    readonly to: string;
    readonly sent: number;
    readonly plan: number;
    readonly pace: number;
    readonly room: number;
    readonly level?: Level;
  }[];
  readonly waiting: { readonly count: number; readonly longest?: string };
  readonly period: {
    readonly key: Period;
    readonly from: string;
    readonly to: string;
    readonly step: Step;
    readonly steps: readonly Step[];
    readonly before?: { readonly from: string; readonly to: string };
  };
  readonly totals: {
    readonly letters: number;
    readonly plan: number;
    readonly answers: number;
    readonly replied: number;
    readonly interested: number;
    readonly deals: number;
    readonly money: number;
    readonly returned: number;
    readonly complaints: number;
    readonly changed: number;
    readonly speed: {
      readonly total: number;
      readonly inTime: number;
      readonly medianMinutes?: number;
    };
  };
  readonly changes: readonly Change[];
  readonly buckets: readonly Bucket[];
  readonly scores: readonly {
    readonly key: string;
    readonly title: string;
    readonly text: string;
    readonly level?: Level;
    readonly note?: string;
  }[];
  readonly focus?: { readonly title: string; readonly text: string };
  readonly people?: readonly {
    readonly code: string;
    readonly name: string;
    readonly letters: number;
    readonly plan: number;
    readonly level?: Level;
    readonly replied: number;
    readonly deals: number;
    readonly moneyCents: number;
  }[];
  readonly payouts?: {
    readonly paidCents: number;
    readonly dueCents: number;
    readonly askedCents: number;
    readonly periodCents: number;
    readonly items: readonly {
      readonly on: string;
      readonly amountCents: number;
      readonly state: string;
      readonly note?: string;
    }[];
  };
  readonly mailboxes: readonly {
    readonly code: string;
    readonly active: boolean;
    readonly cap: number;
    readonly firstSentOn?: string;
  }[];
}

export interface CardQuery {
  readonly code: string;
  readonly period: Period;
  readonly step?: Step | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

// ---------------------------------------------------------------- loading

export type Loaded<T> =
  | { readonly kind: 'ok'; readonly data: T }
  /** No API address: neither `VITE_API_URL` nor the `api` parameter (`apiAddress`). */
  | { readonly kind: 'not_configured' }
  /** Opened in a browser, not from the bot: there is no Telegram signature. */
  | { readonly kind: 'outside_telegram' }
  | { readonly kind: 'refused'; readonly status: 401 | 403 | 503 }
  /** The api does not know this address yet, or there is no such participant. */
  | { readonly kind: 'not_found' }
  | { readonly kind: 'failed' };

/** Reads the api with the Telegram signature as `Authorization: tma <initData>`. */
async function load<T>(
  apiUrl: string | undefined,
  initData: string | undefined,
  path: string,
  signal: AbortSignal,
): Promise<Loaded<T>> {
  const gate = panelGate(apiUrl, initData);
  if (gate !== undefined || apiUrl === undefined || initData === undefined) {
    return { kind: gate ?? 'not_configured' };
  }
  try {
    const response = await fetch(`${apiUrl.trim().replace(/\/+$/, '')}${path}`, {
      headers: { authorization: `tma ${initData}` },
      cache: 'no-store',
      signal,
    });
    if (response.status === 401 || response.status === 403 || response.status === 503) {
      return { kind: 'refused', status: response.status };
    }
    if (response.status === 404) return { kind: 'not_found' };
    if (!response.ok) return { kind: 'failed' };
    return { kind: 'ok', data: (await response.json()) as T };
  } catch {
    return { kind: 'failed' };
  }
}

export function loadPanel(
  apiUrl: string | undefined,
  initData: string | undefined,
  signal: AbortSignal,
): Promise<Loaded<Panel>> {
  return load<Panel>(apiUrl, initData, '/api/panel', signal);
}

export function loadCard(
  apiUrl: string | undefined,
  initData: string | undefined,
  query: CardQuery,
  signal: AbortSignal,
): Promise<Loaded<Card>> {
  const parameters = new URLSearchParams({ code: query.code, period: query.period });
  if (query.step !== undefined) parameters.set('step', query.step);
  if (query.period === 'custom') {
    if (query.from !== undefined) parameters.set('from', query.from);
    if (query.to !== undefined) parameters.set('to', query.to);
  }
  return load<Card>(apiUrl, initData, `/api/panel/card?${parameters.toString()}`, signal);
}
