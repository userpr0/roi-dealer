import { describe, expect, it } from 'vitest';
import type { DraftCandidate } from '@roi-dealer/database';
import { companyIdSchema, queueScore, toTimestamp } from '@roi-dealer/domain';
import {
  chainsFinishedBefore,
  FIRST_LETTER_TEMPLATE,
  rankCandidates,
  writeOutreachTask,
} from '@roi-dealer/outreach';

const candidate = (
  code: string,
  niche: string,
  findings: DraftCandidate['findings'],
): DraftCandidate => ({
  companyId: companyIdSchema.parse('0194f5b0-0000-7000-8000-00000000000' + code.slice(-1)),
  code,
  version: 2,
  niche,
  area: 'tampa-fl',
  business: `Fixture ${code}`,
  findings,
});

describe('the plan of the first letters (phase 44 part 2b, step 2b-2)', () => {
  it('names the template of a first letter by the writing task and its version', () => {
    expect(FIRST_LETTER_TEMPLATE).toBe(`write-outreach@${String(writeOutreachTask.version)}`);
  });

  it('puts the companies in the queue order: heavier findings and better replying niches first', () => {
    const noSite = candidate('P-000001', 'roofing', [{ code: 'no_site' }]);
    const minor = candidate('P-000002', 'roofing', [{ code: 'missing_alt', count: 3 }]);
    const problems = candidate('P-000003', 'hvac', [{ code: 'no_https' }, { code: 'slow' }]);
    const sound = candidate('P-000004', 'hvac', []);
    const ranked = rankCandidates([minor, sound, problems, noSite], []);
    expect(ranked.map((item) => item.candidate.code)).toEqual([
      'P-000003',
      'P-000001',
      'P-000002',
      'P-000004',
    ]);
    expect(ranked[0]?.score).toBe(queueScore(problems.findings, { finished: 0, replied: 0 }));

    // A niche that replies to this template moves up; other templates do not count.
    const stats = [
      { niche: 'roofing', template: FIRST_LETTER_TEMPLATE, finished: 100, replied: 20 },
      { niche: 'hvac', template: 'write-outreach@0', finished: 100, replied: 50 },
    ];
    expect(rankCandidates([problems, noSite], stats).map((item) => item.candidate.code)).toEqual([
      'P-000001',
      'P-000003',
    ]);
  });

  it('counts a chain finished 14 days after its first letter', () => {
    expect(chainsFinishedBefore(toTimestamp(new Date('2027-01-20T12:00:00.000Z')))).toBe(
      '2027-01-06T12:00:00.000Z',
    );
  });
});
