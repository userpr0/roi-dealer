import { modelName } from '@roi-dealer/ai-runtime';
import type { Database, EditStats, ModelChoice, VersionResult } from '@roi-dealer/database';
import {
  CHANGE_MIN_CASES,
  CORRECTIONS_MIN_LETTERS,
  MODEL_MIN_CHOICES,
  REPLIES_MIN_COMPANIES,
  toTimestamp,
  versionVerdict,
  type LetterKind,
  type VersionVerdict,
} from '@roi-dealer/domain';
import { chainsFinishedBefore, OUTREACH_GUARD } from '@roi-dealer/outreach';
import { EDIT_REASON_LABELS } from './outreach-marks.js';
import { sharePercent } from './outreach-report.js';
import { weekFocus, type WeekFocus } from './panel-team.js';

/*
 * «Что улучшить» (D-117; docs/PROMPT_DEPARTMENT.md): the message that follows Monday's review — what
 * people correct most in the letters and answers of AI, whether the newer version of an instruction
 * is better than the one before, whose drafts people take, and the weakest number of the week. One
 * change a week: Claude proposes and examines it, the owner switches it on. Counts and codes from
 * the database, never AI.
 */

export interface ImprovementFacts {
  /** First letters and answers to clients by version, the newest first. */
  readonly corrections: Readonly<Record<LetterKind, readonly EditStats[]>>;
  /** What the versions of the first letter brought, the newest first. */
  readonly replies: readonly VersionResult[];
  readonly choices: readonly ModelChoice[];
  readonly focus?: WeekFocus | undefined;
}

const KIND_TITLES: Readonly<Record<LetterKind, string>> = {
  chain: 'Первые письма',
  answer: 'Ответы клиентам',
};
const KINDS = ['chain', 'answer'] as const;

type Versioned = EditStats & { readonly taskVersion: number };
/** Only what AI wrote: the versions of its instructions. */
const written = (stats: readonly EditStats[]): Versioned[] =>
  stats.filter((item): item is Versioned => item.taskVersion !== undefined);

/** The reasons that say what to change: «просто хочу иначе» does not. */
const named = (stats: EditStats | undefined): EditStats['reasons'] =>
  (stats?.reasons ?? []).filter((item) => item.reason !== 'other');

const percent = (probability: number): string => `${String(Math.round(probability * 100))} %`;

function verdictText(verdict: VersionVerdict, least: string): string {
  switch (verdict.state) {
    case 'early':
      return `рано сравнивать, нужно ${least}`;
    case 'better':
      return `лучше, вероятность ${percent(verdict.probability)}`;
    case 'worse':
      return `хуже, вероятность ${percent(verdict.probability)}`;
    case 'unclear':
      return 'разница может быть случайной';
  }
}

const correctionsVerdict = (before: EditStats, now: EditStats): VersionVerdict =>
  versionVerdict(
    { count: before.changed, total: before.handled },
    { count: now.changed, total: now.handled },
    { least: CORRECTIONS_MIN_LETTERS, better: 'lower' },
  );

const repliesVerdict = (before: VersionResult, now: VersionResult): VersionVerdict =>
  versionVerdict(
    { count: before.replied, total: before.finished },
    { count: now.replied, total: now.finished },
    { least: REPLIES_MIN_COMPANIES, better: 'higher' },
  );

function correctionLines(kind: LetterKind, stats: readonly EditStats[]): string[] {
  const [now, before] = written(stats);
  if (now === undefined) return [];
  const [top] = named(now);
  const early =
    top === undefined || top.count >= CHANGE_MIN_CASES
      ? ''
      : ` Рано судить: нужно ${String(CHANGE_MIN_CASES)} с одной причиной.`;
  return [
    `✏️ ${KIND_TITLES[kind]}, инструкция ${String(now.taskVersion)}: исправили ${String(now.changed)} из ${String(now.handled)}.` +
      (top === undefined
        ? ''
        : ` Чаще всего — «${EDIT_REASON_LABELS[top.reason]}»: ${String(top.count)}.${early}`),
    ...(before === undefined
      ? []
      : [
          `   Было → стало: ${sharePercent(before.changed, before.handled)} с инструкцией ${String(before.taskVersion)} → ${sharePercent(now.changed, now.handled)} — ${verdictText(correctionsVerdict(before, now), `по ${String(CORRECTIONS_MIN_LETTERS)} писем`)}.`,
        ]),
  ];
}

function replyLines(versions: readonly VersionResult[]): string[] {
  const [now, before] = versions;
  if (now === undefined) return [];
  const share = (item: VersionResult): string =>
    item.finished === 0
      ? 'законченных цепочек ещё нет'
      : `${String(item.replied)} из ${String(item.finished)} (${sharePercent(item.replied, item.finished)})`;
  if (before === undefined) {
    return [
      `💬 Ответили на письма, инструкция ${String(now.taskVersion)}: ${share(now)}.` +
        (now.finished < REPLIES_MIN_COMPANIES
          ? ` Рано судить: нужно ${String(REPLIES_MIN_COMPANIES)} компаний.`
          : ''),
    ];
  }
  return [
    `💬 Ответили на письма: ${share(before)} с инструкцией ${String(before.taskVersion)} → ${share(now)} с инструкцией ${String(now.taskVersion)} — ${verdictText(repliesVerdict(before, now), `по ${String(REPLIES_MIN_COMPANIES)} компаний`)}.`,
  ];
}

function choiceLines(kind: LetterKind, choices: readonly ModelChoice[]): string[] {
  const models = choices.filter((choice) => choice.kind === kind);
  const made = models.reduce((sum, choice) => sum + choice.taken, 0);
  if (made === 0) return [];
  const list = [...models]
    .sort((one, other) => other.taken - one.taken)
    .map(
      ({ model, offered, taken }) => `${modelName(model)} — ${String(taken)} из ${String(offered)}`,
    )
    .join(', ');
  return [
    `🤖 Чей вариант берут, ${KIND_TITLES[kind].toLowerCase()}: ${list}.` +
      (made < MODEL_MIN_CHOICES
        ? ` Рано судить: выборов ${String(made)} из ${String(MODEL_MIN_CHOICES)}.`
        : ''),
  ];
}

const FOR_CLAUDE = 'Скопируйте это сообщение Claude';

/** The one change of the week: a worse version goes back first, then what is corrected most. */
function changeOf({ corrections, focus, replies }: ImprovementFacts): string {
  const [reply, replyBefore] = replies;
  const versions = KINDS.map((kind) => ({ kind, stats: written(corrections[kind]) }));
  const worse = [
    ...(reply !== undefined &&
    replyBefore !== undefined &&
    repliesVerdict(replyBefore, reply).state === 'worse'
      ? [{ kind: 'chain' as const, version: replyBefore.taskVersion }]
      : []),
    ...versions.flatMap(({ kind, stats: [now, before] }) =>
      now !== undefined && before !== undefined && correctionsVerdict(before, now).state === 'worse'
        ? [{ kind, version: before.taskVersion }]
        : [],
    ),
  ][0];
  if (worse !== undefined) {
    return `новая инструкция хуже прежней — «${KIND_TITLES[worse.kind]}». ${FOR_CLAUDE}: он вернёт инструкцию ${String(worse.version)}, включаете вы.`;
  }
  const [reason] = versions
    .flatMap(({ kind, stats: [now] }) => named(now).map((item) => ({ kind, ...item })))
    .filter((item) => item.count >= CHANGE_MIN_CASES)
    .sort((one, other) => other.count - one.count);
  if (reason !== undefined) {
    return `«${KIND_TITLES[reason.kind]}» — «${EDIT_REASON_LABELS[reason.reason]}». ${FOR_CLAUDE}: он поменяет инструкцию и проверит её экзаменом, включаете вы.`;
  }
  return focus === undefined
    ? 'менять рано, копим данные.'
    : 'слабое место выше. Инструкции AI не трогаем: данных мало.';
}

export function improvementText(facts: ImprovementFacts): string {
  const { choices, corrections, focus, replies } = facts;
  return [
    '🔧 Что улучшить',
    '',
    ...KINDS.flatMap((kind) => correctionLines(kind, corrections[kind])),
    ...replyLines(replies),
    ...KINDS.flatMap((kind) => choiceLines(kind, choices)),
    ...(focus === undefined
      ? []
      : [`📉 Слабое место недели — «${focus.title}»: ${focus.text}. ${focus.advice}`]),
    '',
    `👉 Одно изменение недели: ${changeOf(facts)}`,
  ].join('\n');
}

/** The message; none before the first letter of AI was sent or corrected. */
export async function weeklyImprovement(
  database: Database,
  nowMs: number,
): Promise<string | undefined> {
  const { outreachResults, outreachVariants } = database;
  const [chain, answer] = await Promise.all([
    outreachResults.editStats('chain', OUTREACH_GUARD),
    outreachResults.editStats('answer', OUTREACH_GUARD),
  ]);
  if (written(chain).length === 0 && written(answer).length === 0) return undefined;
  const finishedBefore = chainsFinishedBefore(toTimestamp(new Date(nowMs)));
  const [replies, choices, focus] = await Promise.all([
    outreachResults.versionResults(finishedBefore, OUTREACH_GUARD),
    outreachVariants.choices(OUTREACH_GUARD),
    weekFocus(database, nowMs, OUTREACH_GUARD),
  ]);
  return improvementText({ corrections: { chain, answer }, replies, choices, focus });
}
