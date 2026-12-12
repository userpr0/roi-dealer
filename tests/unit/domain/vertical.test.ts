import { describe, expect, it } from 'vitest';
import { checkVerticalRisk, VERTICAL_KEYS, VERTICALS, verticalOf } from '@roi-dealer/domain';

describe('verticals and their risk rules (phase 06b, ADR-0017)', () => {
  it('keeps unique keys, names and no forbidden verticals', () => {
    expect(new Set(VERTICAL_KEYS).size).toBe(VERTICALS.length);
    expect(VERTICAL_KEYS).toContain('small-business-ai');
    for (const forbidden of ['adult', 'nutra']) expect(verticalOf(forbidden)).toBeUndefined();
  });

  it('refuses income promises in money verticals', () => {
    for (const text of [
      'Guaranteed income in 30 days',
      'Make $500 a day with this AI tool',
      'Risk-free returns for your savings',
    ]) {
      expect(checkVerticalRisk(text, 'small-business-ai'), text).toEqual([
        { rule: 'no_income_promises', text: 'без обещаний дохода и инвестиционных советов' },
      ]);
    }
    expect(checkVerticalRisk('Save 3 hours a week on invoices', 'small-business-ai')).toEqual([]);
  });

  it('refuses medical promises, a persona that «tried it» and flirting', () => {
    expect(checkVerticalRisk('This tea cures anxiety', 'health-habits')).toHaveLength(1);
    expect(checkVerticalRisk('I tried this serum for a week', 'beauty')).toHaveLength(1);
    expect(checkVerticalRisk('Hey babe, date me', 'dating')).toHaveLength(1);
    expect(checkVerticalRisk('Hey babe, date me', 'home')).toEqual([]);
    expect(checkVerticalRisk('anything', 'unknown')).toEqual([]);
  });
});
