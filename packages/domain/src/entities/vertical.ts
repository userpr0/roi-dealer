/*
 * Verticals (phase 06b, ADR-0017, D-049): the registry of the niches the scouts search, each with
 * its risk level and rules. The rules are code (never AI): `checkVerticalRisk` lists what a draft
 * text breaks. There are no forbidden verticals in the registry (adult, nutra with health
 * promises — section 6 of the brief). A new vertical is a change of this file in a pull request.
 */

export const VERTICAL_RISKS = ['restricted', 'normal'] as const;
export type VerticalRisk = (typeof VERTICAL_RISKS)[number];

export const VERTICAL_RULES = [
  'no_income_promises',
  'no_medical_promises',
  'no_persona_tried_it',
  'no_flirting',
] as const;
export type VerticalRule = (typeof VERTICAL_RULES)[number];

export interface Vertical {
  readonly key: string;
  /** The name in the owner's language; the same as the library vertical (phase 35). */
  readonly name: string;
  readonly risk: VerticalRisk;
  readonly rules: readonly VerticalRule[];
}

export const VERTICALS: readonly Vertical[] = [
  {
    key: 'small-business-ai',
    name: 'AI-инструменты и деньги малого бизнеса',
    risk: 'restricted',
    rules: ['no_income_promises'],
  },
  { key: 'beauty', name: 'Красота и уход', risk: 'restricted', rules: ['no_persona_tried_it'] },
  {
    key: 'health-habits',
    name: 'Здоровье и привычки',
    risk: 'restricted',
    rules: ['no_medical_promises'],
  },
  { key: 'dating', name: 'Отношения и знакомства', risk: 'restricted', rules: ['no_flirting'] },
  {
    key: 'money-personal',
    name: 'Личные финансы',
    risk: 'restricted',
    rules: ['no_income_promises'],
  },
  { key: 'home', name: 'Дом и быт', risk: 'normal', rules: [] },
  { key: 'goods', name: 'Полезные товары', risk: 'normal', rules: [] },
];

export const VERTICAL_KEYS: readonly string[] = VERTICALS.map((vertical) => vertical.key);

export function verticalOf(key: string): Vertical | undefined {
  return VERTICALS.find((vertical) => vertical.key === key);
}

export const VERTICAL_RULE_TEXTS: Readonly<Record<VerticalRule, string>> = {
  no_income_promises: 'без обещаний дохода и инвестиционных советов',
  no_medical_promises: 'без медицинских обещаний',
  no_persona_tried_it: 'AI-персонаж не пишет «я попробовала»',
  no_flirting: 'персонаж не флиртует',
};

/** English phrases each rule refuses; the texts of drafts and scripts are English (D-008). */
const RULE_PATTERNS: Readonly<Record<VerticalRule, readonly RegExp[]>> = {
  no_income_promises: [
    /\b(?:guaranteed?|guarantee)\b[^.!?]{0,40}\b(?:income|profit|returns?|earnings|money)\b/i,
    /\b(?:make|earn)\s+\$?\d[\d,.]*k?\s*(?:\/|per|a)\s*(?:day|week|month)\b/i,
    /\b(?:get rich|passive income guaranteed|risk[- ]free (?:returns?|profit|investment))\b/i,
    /\b(?:you should (?:buy|invest in)|invest (?:now|today) in)\b/i,
  ],
  no_medical_promises: [
    /\b(?:cures?|heals?|treats?|prevents?)\b[^.!?]{0,30}\b(?:disease|cancer|diabetes|depression|anxiety|illness|condition)\b/i,
    /\b(?:clinically proven|doctor[- ]approved|no side effects)\b/i,
    /\blose\s+\d+\s*(?:lbs?|pounds|kg)\s+in\s+\d+\s*(?:days?|weeks?)\b/i,
  ],
  no_persona_tried_it: [
    /\bI\s+(?:tried|used|tested|have been using)\b[^.!?]{0,40}\b(?:it|this|cream|serum|product|routine|mask)\b/i,
    /\bmy skin\b/i,
  ],
  no_flirting: [/\b(?:babe|baby|sexy|hot stuff|date me|kiss(?:es)?|flirt(?:ing)?)\b/i],
};

export interface VerticalRiskIssue {
  readonly rule: VerticalRule;
  readonly text: string;
}

/** What a draft text breaks among the rules of its vertical; empty when nothing or no vertical. */
export function checkVerticalRisk(text: string, verticalKey: string): VerticalRiskIssue[] {
  const vertical = verticalOf(verticalKey);
  if (vertical === undefined) return [];
  return vertical.rules
    .filter((rule) => RULE_PATTERNS[rule].some((pattern) => pattern.test(text)))
    .map((rule) => ({ rule, text: VERTICAL_RULE_TEXTS[rule] }));
}
