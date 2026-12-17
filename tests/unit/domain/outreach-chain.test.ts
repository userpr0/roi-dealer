import { describe, expect, it } from 'vitest';
import {
  chainAlarms,
  draftsWanted,
  findingWeight,
  lettersDay,
  mailboxDailyCap,
  mailboxPauseReason,
  nextStepDue,
  nextWeekday,
  OUTREACH_AREAS,
  queueScore,
  replyWait,
  sendingDays,
  toTimestamp,
} from '@roi-dealer/domain';

const at = (iso: string) => toTimestamp(new Date(iso));

describe('the guards of the letters domain (phase 44 part 2b, D-086)', () => {
  it('warms a mailbox up 10 → 20 → 30 letters a day and never more', () => {
    expect(mailboxDailyCap(undefined, '2027-01-04')).toBe(10);
    expect(mailboxDailyCap('2027-01-04', '2027-01-04')).toBe(10);
    expect(mailboxDailyCap('2027-01-04', '2027-01-10')).toBe(10);
    expect(mailboxDailyCap('2027-01-04', '2027-01-11')).toBe(20);
    expect(mailboxDailyCap('2027-01-04', '2027-01-18')).toBe(30);
    expect(mailboxDailyCap('2027-01-04', '2028-01-04')).toBe(30);
  });

  it('drafts for the next two letters’ days what the mailboxes may still send (step 2b-2)', () => {
    // Monday 4 January 2027: today and Tuesday; Friday: Friday and Monday; Saturday: Monday, Tuesday.
    expect(sendingDays('2027-01-04')).toEqual(['2027-01-04', '2027-01-05']);
    expect(sendingDays('2027-01-08')).toEqual(['2027-01-08', '2027-01-11']);
    expect(sendingDays('2027-01-09')).toEqual(['2027-01-11', '2027-01-12']);

    // A new mailbox: 10 today and 10 tomorrow.
    expect(draftsWanted([{ sentToday: 0 }], '2027-01-04', 0)).toBe(20);
    // Today's letters are sent and the drafts of tomorrow wait: nothing new.
    expect(draftsWanted([{ firstSentOn: '2027-01-04', sentToday: 10 }], '2027-01-04', 10)).toBe(0);
    // Two warmed-up mailboxes of one seller: 30 + 30 a day, less what went out and what waits.
    const warm = { firstSentOn: '2026-11-02', sentToday: 12 };
    expect(draftsWanted([warm, { ...warm, sentToday: 0 }], '2027-01-04', 25)).toBe(
      18 + 30 + 60 - 25,
    );
    // On a Saturday the next days are Monday and Tuesday, whole; sent today does not count.
    expect(draftsWanted([warm], '2027-01-09', 0)).toBe(60);
    // The second week of the warm-up starts on day 7.
    expect(draftsWanted([{ firstSentOn: '2027-01-04', sentToday: 10 }], '2027-01-08', 0)).toBe(
      0 + 20,
    );
    // More waiting than room: none.
    expect(draftsWanted([{ sentToday: 0 }], '2027-01-04', 50)).toBe(0);
    expect(draftsWanted([], '2027-01-04', 0)).toBe(0);
  });

  it('pauses a mailbox on two returned letters over 2 % of the last 50, or on any complaint', () => {
    const letters = (bounced: number, total: number) =>
      Array.from({ length: total }, (_, index) => ({ bounced: index < bounced }));
    expect(mailboxPauseReason(letters(1, 10), 0)).toBeUndefined();
    expect(mailboxPauseReason(letters(2, 50), 0)).toBe('bounces');
    expect(mailboxPauseReason(letters(2, 10), 0)).toBe('bounces');
    expect(mailboxPauseReason(letters(0, 50), 1)).toBe('complaint');
    // Only the newest 50 count: two old returns among 120 letters do not pause.
    const old = [...letters(0, 100), { bounced: true }, { bounced: true }];
    expect(mailboxPauseReason(old, 0)).toBeUndefined();
  });

  it('dates the chain: day 3 and day 8 after the first letter, on weekdays', () => {
    // Monday 4 January 2027.
    expect(nextStepDue(2, { first: '2027-01-04' })).toBe('2027-01-07');
    expect(nextStepDue(3, { first: '2027-01-04', second: '2027-01-07' })).toBe('2027-01-12');
    // Sent late: the third letter waits four days after the second.
    expect(nextStepDue(3, { first: '2027-01-04', second: '2027-01-11' })).toBe('2027-01-15');
    // Thursday + 3 = Sunday → Monday.
    expect(nextStepDue(2, { first: '2027-01-07' })).toBe('2027-01-11');
    expect(nextWeekday('2027-01-09')).toBe('2027-01-11');
    expect(() => nextStepDue(3, { first: '2027-01-04' })).toThrow();
  });

  it('counts the letters day in US Eastern time', () => {
    expect(lettersDay(at('2027-01-05T03:00:00Z'))).toBe('2027-01-04');
    expect(lettersDay(at('2027-01-05T15:00:00Z'))).toBe('2027-01-05');
  });

  it('times the answer to a client: a reminder after an hour, the owner after two', () => {
    const replied = at('2027-01-05T15:00:00Z');
    expect(replyWait(replied, at('2027-01-05T15:30:00Z'))).toEqual({ minutes: 30, level: 'ok' });
    expect(replyWait(replied, at('2027-01-05T16:00:00Z')).level).toBe('nudge');
    expect(replyWait(replied, at('2027-01-05T17:10:00Z'))).toEqual({
      minutes: 130,
      level: 'escalate',
    });
  });

  it('raises the alarm per company over the whole chain, after 300 companies', () => {
    const groups = [
      { key: 'roofing', finished: 300, replied: 5 },
      { key: 'hvac', finished: 300, replied: 6 },
      { key: 'house-cleaning', finished: 299, replied: 0 },
    ];
    expect(chainAlarms(groups).map((group) => group.key)).toEqual(['roofing']);
  });

  it('puts heavy findings and replying niches first in the queue', () => {
    expect(findingWeight('no_site')).toBe(10);
    expect(findingWeight('no_https')).toBe(10);
    expect(findingWeight('missing_alt')).toBe(1);
    const fresh = { finished: 0, replied: 0 };
    const insecure = queueScore([{ code: 'no_https' }, { code: 'not_mobile' }], fresh);
    const minor = queueScore([{ code: 'missing_alt', count: 4 }], fresh);
    const sound = queueScore([], fresh);
    expect(insecure).toBeGreaterThan(minor);
    expect(minor).toBe(sound);
    // The same findings rank higher in a niche whose chains get answers.
    const replying = queueScore([{ code: 'no_https' }], { finished: 200, replied: 20 });
    const silent = queueScore([{ code: 'no_https' }], { finished: 200, replied: 0 });
    expect(replying).toBeGreaterThan(silent);
  });

  it('adds six cities with sound boxes (D-086)', () => {
    expect(OUTREACH_AREAS).toHaveLength(9);
    expect(new Set(OUTREACH_AREAS.map((area) => area.key)).size).toBe(9);
    for (const area of OUTREACH_AREAS) {
      expect(area.bbox.xmin).toBeLessThan(area.bbox.xmax);
      expect(area.bbox.ymin).toBeLessThan(area.bbox.ymax);
      expect(area.bbox.xmax - area.bbox.xmin).toBeLessThanOrEqual(1);
      expect(area.label.endsWith(`, ${area.state}`)).toBe(true);
    }
  });
});
