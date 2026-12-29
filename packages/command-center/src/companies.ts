import type { Database } from '@roi-dealer/database';
import {
  companyCodeSchema,
  companyIdSchema,
  OUTREACH_AREAS,
  OUTREACH_NICHES,
  timestampMs,
  type Actor,
  type CompanyStatus,
  type SiteFinding,
  type SiteFindingCode,
} from '@roi-dealer/domain';
import { callbackButton, type CallbackContext, type CommandContext } from '@roi-dealer/telegram';
import { formatKyivDate } from './kyiv-time.js';

/*
 * /companies (phase 44 part 1): the outreach base in numbers — companies by niche, area and
 * status, and what the site robot found as shares of the checked sites. A company is shown by
 * its code only; its contact opens with a button, and the press is in the access log.
 */

export const COMPANIES_PREFIX = 'pb';

const NICHE_LABELS: Readonly<Record<string, string>> = {
  'house-cleaning': 'уборка домов',
  roofing: 'кровля',
  hvac: 'отопление и кондиционеры',
};

export const COMPANY_STATUS_LABELS: Readonly<Record<CompanyStatus, string>> = {
  found: 'найдена',
  checked: 'проверена',
  queued: 'в очереди',
  contacted: 'написали',
  replied: 'ответили',
  won: 'клиент',
  lost: 'отказ',
  do_not_contact: 'не писать',
};

export const FINDING_LABELS: Readonly<Record<SiteFindingCode, string>> = {
  no_site: 'нет сайта',
  unreachable: 'сайт не открывается',
  no_https: 'нет https',
  not_mobile: 'не для телефона',
  slow: 'медленный ответ',
  missing_alt: 'картинки без подписи',
  no_lang: 'не указан язык',
  unlabeled_inputs: 'поля без подписей',
  no_booking: 'нет записи онлайн',
  outdated: 'давно не обновлялся',
  no_contact_form: 'нет формы заявки',
  no_click_to_call: 'телефон не нажимается',
  no_meta: 'нет заголовка или описания',
  broken_links: 'битые ссылки',
  old_tech: 'устаревшие технологии',
};

const CONTACT_LABELS = [
  ['business', 'бизнес'],
  ['site', 'сайт'],
  ['phone', 'телефон'],
  ['address', 'адрес'],
  ['email', 'почта'],
] as const;

export const nicheLabel = (key: string): string => NICHE_LABELS[key] ?? key;
export const areaLabel = (key: string): string =>
  OUTREACH_AREAS.find((area) => area.key === key)?.label ?? key;

function findingText(finding: SiteFinding): string {
  const label = FINDING_LABELS[finding.code];
  return finding.count === undefined ? label : `${label} (${String(finding.count)})`;
}

const percent = (part: number, whole: number): string =>
  `${String(whole === 0 ? 0 : Math.round((part / whole) * 100))} %`;

/** The base in numbers: per niche and area, the statuses and the top findings. */
export async function companiesText(
  database: Pick<Database, 'companies'>,
  owner: Actor,
): Promise<string> {
  const counts = await database.companies.counts(owner);
  if (counts.length === 0) {
    return [
      '🏢 База писем пуста.',
      'Компании добавит сборщик Overture после доступа в /decisions; сайты проверит робот.',
    ].join('\n');
  }
  const shares = await database.companies.findingShares(owner);
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  const lines = [`🏢 База писем: ${String(total)} компаний`];
  for (const niche of OUTREACH_NICHES) {
    for (const area of OUTREACH_AREAS) {
      const rows = counts.filter((item) => item.niche === niche.key && item.area === area.key);
      if (rows.length === 0) continue;
      const all = rows.reduce((sum, item) => sum + item.count, 0);
      const statuses = rows
        .map((item) => `${COMPANY_STATUS_LABELS[item.status]} ${String(item.count)}`)
        .join(', ');
      lines.push(
        '',
        `• ${nicheLabel(niche.key)} · ${areaLabel(area.key)}: ${String(all)} — ${statuses}`,
      );
      const found = shares.filter((item) => item.niche === niche.key && item.area === area.key);
      const checked = found[0]?.checked ?? 0;
      if (checked > 0) {
        const top = found
          .slice(0, 4)
          .map((item) => `${FINDING_LABELS[item.code]} ${percent(item.count, item.checked)}`)
          .join(', ');
        lines.push(`  проверено ${String(checked)}: ${top}`);
      }
    }
  }
  lines.push('', 'Карточка: /companies P-000001 — код, статус, находки, кнопка контакта.');
  return lines.join('\n');
}

export interface CompaniesFlowDeps {
  readonly database: Pick<Database, 'companies' | 'repositories'>;
  readonly owner: (telegramUserId: number) => Actor;
}

export interface CompaniesFlow {
  readonly companies: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
}

export function createCompaniesFlow(deps: CompaniesFlowDeps): CompaniesFlow {
  const { database } = deps;
  return {
    async companies(context) {
      const owner = deps.owner(context.userId);
      const code = context.args.trim().toUpperCase();
      if (code === '') {
        await context.reply(await companiesText(database, owner));
        return;
      }
      if (!companyCodeSchema.safeParse(code).success) {
        await context.reply('Код компании — P и шесть цифр, например /companies P-000001.');
        return;
      }
      const company = await database.repositories.companies.getByCode(code);
      if (company === undefined) {
        await context.reply(`Компании ${code} нет в базе.`);
        return;
      }
      const check = await database.companies.lastCheck(company.id, owner);
      const lines = [
        `🏢 ${company.code}: ${nicheLabel(company.niche)} · ${areaLabel(company.area)}`,
        `Статус: ${COMPANY_STATUS_LABELS[company.status]}`,
        check === undefined
          ? 'Сайт ещё не проверен.'
          : `Проверка ${formatKyivDate(timestampMs(check.checkedAt))}, страниц ${String(check.pages)}: ` +
            (check.findings.length === 0
              ? 'находок нет'
              : check.findings.map(findingText).join(', ')),
      ];
      await context.reply(lines.join('\n'), [
        [callbackButton('👤 Контакт', `${COMPANIES_PREFIX}:c:${company.id}`)],
      ]);
    },

    async handleButton(context) {
      // The router passes the data after `pb:`.
      const [action, first] = context.data.split(':');
      if (action !== 'c') {
        await context.answer('Неизвестная кнопка.');
        return;
      }
      const id = companyIdSchema.safeParse(first);
      const company = id.success
        ? await database.repositories.companies.getById(id.data)
        : undefined;
      const contact =
        company === undefined
          ? undefined
          : await database.companies.contact(company.id, deps.owner(context.userId));
      if (company === undefined || contact === undefined) {
        await context.answer('Контакта нет.');
        return;
      }
      const lines = [`👤 ${company.code}`];
      for (const [key, label] of CONTACT_LABELS) {
        const value = contact[key];
        if (value !== undefined) lines.push(`${label}: ${value}`);
      }
      if (lines.length === 1) lines.push('Полей контакта нет.');
      await context.reply(lines.join('\n'));
      await context.answer('Контакт');
    },
  };
}
