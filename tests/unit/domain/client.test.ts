import { describe, expect, it } from 'vitest';
import {
  clientCode,
  clientIdSchema,
  createClient,
  createEngagement,
  engagementIdSchema,
  moveClient,
  moveEngagement,
  toTimestamp,
} from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';
import { AGENT, OWNER } from '../../support/domain.js';

const at = toTimestamp(new Date('2026-12-08T10:00:00Z'));
const newClient = () =>
  createClient(
    {
      code: clientCode(1),
      vertical: 'AI-инструменты малого бизнеса',
      market: 'US',
      channel: 'fiverr',
    },
    { id: clientIdSchema.parse(uuidv7()), actor: OWNER, at },
  );

describe('agency clients (phase 20c, ADR-0020)', () => {
  it('numbers clients as C-0001 and starts them as prospects', () => {
    expect(clientCode(1)).toBe('C-0001');
    expect(clientCode(12345)).toBe('C-12345');
    expect(() => clientCode(0)).toThrow();
    expect(newClient()).toMatchObject({ code: 'C-0001', status: 'prospect', version: 1 });
  });

  it('moves along the funnel, loses from anywhere and lets a lost client return', () => {
    const won = moveClient(newClient(), 'won', { actor: OWNER, at });
    const active = moveClient(won, 'active', { actor: OWNER, at });
    const lost = moveClient(active, 'lost', { actor: OWNER, at });
    expect(lost).toMatchObject({ status: 'lost', version: 4 });
    expect(moveClient(lost, 'contacted', { actor: OWNER, at }).status).toBe('contacted');
    expect(() => moveClient(newClient(), 'done', { actor: OWNER, at })).toThrow(
      expect.objectContaining({ code: 'invalid_transition' }),
    );
  });

  it('keeps names and contacts out of the client itself, and AI out of the decisions', () => {
    for (const vertical of ['Joe joe@cafe.com', 'see https://cafe.example.com']) {
      expect(() =>
        createClient(
          { code: 'C-0002', vertical, market: 'US', channel: 'direct' },
          { id: clientIdSchema.parse(uuidv7()), actor: OWNER, at },
        ),
      ).toThrow();
    }
    expect(() =>
      createClient(
        { code: 'C-0003', vertical: 'Beauty', market: 'US', channel: 'direct' },
        { id: clientIdSchema.parse(uuidv7()), actor: AGENT, at },
      ),
    ).toThrow(expect.objectContaining({ code: 'owner_required' }));
  });

  it('records work with a price in cents and a short lifecycle', () => {
    const client = newClient();
    const work = createEngagement(
      { clientId: client.id, package: 'Лендинг и автоответы', priceCents: 45_000 },
      { id: engagementIdSchema.parse(uuidv7()), actor: OWNER, at },
    );
    expect(work.status).toBe('proposed');
    const delivered = moveEngagement(
      moveEngagement(work, 'active', { actor: OWNER, at }),
      'delivered',
      {
        actor: OWNER,
        at,
      },
    );
    expect(delivered.status).toBe('delivered');
    expect(() => moveEngagement(delivered, 'active', { actor: OWNER, at })).toThrow();
  });
});
