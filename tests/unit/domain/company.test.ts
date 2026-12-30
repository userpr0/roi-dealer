import { describe, expect, it } from 'vitest';
import {
  companyCode,
  companyIdSchema,
  createCompany,
  DomainError,
  moveCompany,
  type Actor,
  type NewCompany,
} from '@roi-dealer/domain';
import { AGENT, createCtx, ctx, MEMBER, OWNER, SYSTEM } from '../../support/domain.js';

const ROBOT: Actor = { type: 'integration', id: 'robot:site-check' };
const OPEN_DATA: Actor = { type: 'integration', id: 'source:overture-places' };

const data = (overrides: Partial<NewCompany> = {}): NewCompany => ({
  code: companyCode(1),
  niche: 'house-cleaning',
  area: 'tampa-fl',
  source: 'overture-places',
  sourceRecord: '08f2a3c4d5e6f7a8',
  ...overrides,
});

describe('companies of the outreach base (phase 44)', () => {
  it('makes codes P-000001 and refuses impossible numbers', () => {
    expect(companyCode(1)).toBe('P-000001');
    expect(companyCode(123_456)).toBe('P-123456');
    expect(() => companyCode(0)).toThrow(DomainError);
  });

  it('is added by open data or a person, never by AI', () => {
    expect(createCompany(data(), createCtx(companyIdSchema, OPEN_DATA)).status).toBe('found');
    expect(createCompany(data(), createCtx(companyIdSchema, MEMBER)).status).toBe('found');
    expect(() => createCompany(data(), createCtx(companyIdSchema, AGENT))).toThrow(DomainError);
  });

  it('keeps only known niches and areas and plain source records', () => {
    expect(() =>
      createCompany(data({ niche: 'dentists' as never }), createCtx(companyIdSchema, OWNER)),
    ).toThrow();
    expect(() =>
      createCompany(data({ area: 'paris' as never }), createCtx(companyIdSchema, OWNER)),
    ).toThrow();
    expect(() =>
      createCompany(data({ sourceRecord: 'mailto:a@b.com' }), createCtx(companyIdSchema, OWNER)),
    ).toThrow();
  });

  it('lets the robot only mark a company checked and the system never make a deal', () => {
    const found = createCompany(data(), createCtx(companyIdSchema, OPEN_DATA, 0));
    const checked = moveCompany(found, 'checked', ctx(ROBOT, 1));
    expect(checked.status).toBe('checked');
    expect(() => moveCompany(checked, 'queued', ctx(ROBOT, 2))).toThrow(DomainError);
    const queued = moveCompany(checked, 'queued', ctx(SYSTEM, 2));
    expect(() => moveCompany(queued, 'contacted', ctx(AGENT, 3))).toThrow(DomainError);
    // A connected mailbox sends an approved letter and reads the answer itself (ADR-0031).
    const contacted = moveCompany(queued, 'contacted', ctx(SYSTEM, 3));
    const replied = moveCompany(contacted, 'replied', ctx(SYSTEM, 4));
    for (const actor of [AGENT, SYSTEM]) {
      expect(() => moveCompany(replied, 'won', ctx(actor, 5))).toThrow(DomainError);
    }
    expect(moveCompany(replied, 'won', ctx(MEMBER, 5)).status).toBe('won');
    expect(moveCompany(contacted, 'do_not_contact', ctx(SYSTEM, 5)).status).toBe('do_not_contact');
  });

  it('never moves a company out of do_not_contact', () => {
    const found = createCompany(data(), createCtx(companyIdSchema, OPEN_DATA, 0));
    const refused = moveCompany(found, 'do_not_contact', ctx(OWNER, 1));
    expect(() => moveCompany(refused, 'queued', ctx(OWNER, 2))).toThrow(DomainError);
  });
});
