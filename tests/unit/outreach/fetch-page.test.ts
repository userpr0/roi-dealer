import { describe, expect, it } from 'vitest';
import {
  isPrivateAddress,
  SITE_CHECK_ACCESS,
  SITE_ROBOT_VERSION,
  siteRobotUserAgent,
} from '@roi-dealer/outreach';
import { newPrincipalSchema } from '@roi-dealer/domain';

describe('the site robot never reaches into a private network (phase 44)', () => {
  it('refuses private, loopback, link-local and reserved addresses', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '[::1]',
    ]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
  });

  it('lets public addresses through and leaves names to the connect-time check', () => {
    for (const address of ['8.8.8.8', '172.32.0.1', '2606:4700::1111', 'example.com']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it('names itself with a link to its page and asks the owner for its access', () => {
    expect(siteRobotUserAgent('https://api.example.com/robot')).toBe(
      `ROIDealerSiteCheck/${SITE_ROBOT_VERSION} (+https://api.example.com/robot)`,
    );
    expect(newPrincipalSchema.safeParse(SITE_CHECK_ACCESS).success).toBe(true);
    expect(SITE_CHECK_ACCESS.actor).toEqual({ type: 'integration', id: 'robot:site-check' });
  });
});
