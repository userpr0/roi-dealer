import { describe, expect, it } from 'vitest';
import { ALLOW_ALL, DISALLOW_ALL, parseRobots, robotsAllows } from '@roi-dealer/outreach';

const TOKEN = 'ROIDealerSiteCheck';

describe('robots.txt (RFC 9309)', () => {
  it('allows everything without rules and nothing after a server error', () => {
    expect(robotsAllows(ALLOW_ALL, TOKEN, '/contact')).toBe(true);
    expect(robotsAllows(DISALLOW_ALL, TOKEN, '/')).toBe(false);
  });

  it('uses the group of the robot when there is one, else the star group', () => {
    const rules = parseRobots(
      ['User-agent: *', 'Disallow: /', '', 'User-agent: ROIDealerSiteCheck', 'Allow: /'].join('\n'),
    );
    expect(robotsAllows(rules, TOKEN, '/contact')).toBe(true);
    expect(robotsAllows(rules, 'OtherBot', '/contact')).toBe(false);
  });

  it('lets the longest rule win and Allow win a tie', () => {
    const rules = parseRobots(
      [
        'User-agent: *',
        'Disallow: /private',
        'Allow: /private/contact',
        'Disallow: /x',
        'Allow: /x',
      ].join('\n'),
    );
    expect(robotsAllows(rules, TOKEN, '/private/page')).toBe(false);
    expect(robotsAllows(rules, TOKEN, '/private/contact')).toBe(true);
    expect(robotsAllows(rules, TOKEN, '/x')).toBe(true);
  });

  it('understands wildcards, the end sign, comments and an empty Disallow', () => {
    const rules = parseRobots(
      [
        '# comment',
        'User-agent: *',
        'Disallow: /*.pdf$ # files',
        'Disallow: /search*',
        'Disallow:',
      ].join('\n'),
    );
    expect(robotsAllows(rules, TOKEN, '/docs/menu.pdf')).toBe(false);
    expect(robotsAllows(rules, TOKEN, '/docs/menu.pdf?x=1')).toBe(true);
    expect(robotsAllows(rules, TOKEN, '/search?q=1')).toBe(false);
    expect(robotsAllows(rules, TOKEN, '/contact-us')).toBe(true);
  });

  it('matches the parts between wildcards in order, and quickly whatever the file says', () => {
    const allowed = (rule: string, path: string) =>
      robotsAllows(parseRobots(`User-agent: *\nDisallow: ${rule}`), TOKEN, path);
    expect(allowed('/a*b*c$', '/a1b2c')).toBe(false);
    expect(allowed('/a*b*c$', '/a1b2cd')).toBe(true);
    expect(allowed('/a*b*c$', '/a1c2b')).toBe(true);
    expect(allowed('/ab*bc$', '/abc')).toBe(true);
    expect(allowed('/contact$', '/contact')).toBe(false);
    expect(allowed('/contact$', '/contact-us')).toBe(true);
    expect(allowed('*', '/anything')).toBe(false);
    const started = performance.now();
    expect(allowed(`/${'*a'.repeat(5_000)}*x$`, `/${'a'.repeat(10_000)}`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('puts consecutive User-agent lines into one group', () => {
    const rules = parseRobots(
      ['User-agent: a', 'User-agent: roidealersitecheck', 'Disallow: /'].join('\n'),
    );
    expect(robotsAllows(rules, TOKEN, '/')).toBe(false);
    expect(robotsAllows(rules, 'b', '/')).toBe(true);
  });
});
