import type { LetterFacts, LetterText } from '@roi-dealer/database';
import {
  giftOfferLine,
  introOffer,
  introOfferLine,
  outreachAreaKey,
  outreachNicheKey,
  type OutreachLetter,
  type OutreachSenderProfile,
} from '@roi-dealer/domain';
import { selfCheckLine } from './follow-ups.js';
import { composeAnswer, composeFollowUp, composeOutreach, namesGiftPictures } from './letter.js';
import { outreachMaterial, type OutreachMaterial } from './tasks/write-outreach.js';

/*
 * A stored letter as its company will read it: the card in the bot shows exactly what leaves,
 * whether a person sends it from Gmail or the system does (ADR-0031).
 */

/**
 * The facts of a letter as the writer had them; `undefined` when the company's data is not usable.
 * The kind stored with the letter keeps its chain on one reason (D-100).
 */
export function letterMaterial(
  facts: LetterFacts,
  letter: Pick<OutreachLetter, 'offerKind'>,
): OutreachMaterial | undefined {
  const niche = outreachNicheKey(facts.niche);
  const area = outreachAreaKey(facts.area);
  const company = facts.business?.trim() ?? '';
  if (niche === undefined || area === undefined || company === '') return undefined;
  return outreachMaterial({
    company,
    niche,
    area,
    description: facts.description ?? '',
    findings: facts.findings,
    note: '',
    bookingLead: letter.offerKind === 'booking',
  });
}

/**
 * The words, then code's lines (D-077, D-086, D-095). The lines follow the words: a draft written
 * before the gift (D-105) offers no pictures, so it keeps the offer it was written for. Only a first
 * letter has a subject: every other one goes into the same thread.
 */
export function composedLetter(
  letter: Pick<OutreachLetter, 'kind' | 'step' | 'offerKind'>,
  text: LetterText,
  material: OutreachMaterial | undefined,
  sender: OutreachSenderProfile,
  companyCode: string,
): { readonly subject?: string; readonly text: string } {
  if (letter.kind === 'answer') return { text: composeAnswer(text.body, sender) };
  if (letter.step !== 1) return { text: composeFollowUp(text.body, { sender }) };
  const composed = composeOutreach(
    { subject: text.subject ?? '', body: text.body },
    {
      offerLine: namesGiftPictures(text.body)
        ? giftOfferLine(letter.offerKind)
        : introOfferLine(introOffer(companyCode, letter.offerKind)),
      sender,
      postscript: selfCheckLine(material?.findings[0]),
    },
  );
  return { subject: composed.subject, text: composed.text };
}
