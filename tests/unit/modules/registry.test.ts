import { describe, expect, it } from 'vitest';
import {
  hypothesisDesignerAgent,
  landingWriterAgent,
  librarianAgent,
  marketAnalystAgent,
  opportunityAnalystAgent,
  outreachWriterAgent,
  painAnalystAgent,
  replyWriterAgent,
  siteReviewerAgent,
  researcherAgent,
} from '@roi-dealer/agents';
import {
  assertModuleRunning,
  AUTOMATION_CONTROL_ID,
  createSystemControl,
  moduleControlKey,
  pauseSystem,
  systemControlIdSchema,
  toTimestamp,
} from '@roi-dealer/domain';
import {
  createHackerNewsConnector,
  createHackerNewsSearchConnector,
  createLemmyConnector,
  createUkBankHolidaysCollector,
  createUsFederalHolidaysCollector,
  WIKIPEDIA_PAGEVIEWS_CATALOG_KEY,
} from '@roi-dealer/evidence';
import { judgesAgent } from '@roi-dealer/judges';
import { MAILBOX_MODULE_KEY, OVERTURE_MODULE_KEY } from '@roi-dealer/outreach';
import {
  agentModuleKey,
  FUSE_ACTOR,
  MODULES,
  moduleOf,
  moduleStateOf,
  pulseModuleKey,
  sourceModuleKey,
  validateModules,
  type ModulePassport,
} from '@roi-dealer/modules';
import { OWNER } from '../../support/domain.js';

const at = toTimestamp(new Date('2026-12-12T12:00:00.000Z'));

describe('the registry of modules (phase 41, ADR-0023)', () => {
  it('is valid', () => {
    expect(validateModules()).toEqual([]);
  });

  it('has a passport with a switch for every agent, source, Pulse collector and robot the worker runs', () => {
    const agents = [
      painAnalystAgent(),
      opportunityAnalystAgent(),
      researcherAgent({ search: createHackerNewsSearchConnector() }),
      marketAnalystAgent(),
      judgesAgent(),
      hypothesisDesignerAgent(),
      landingWriterAgent(),
      librarianAgent(),
      outreachWriterAgent(),
      replyWriterAgent(),
      siteReviewerAgent({
        fetchPage: () => Promise.reject(new Error('no network here')),
        userAgent: 'test',
      }),
    ];
    const keys = [
      ...agents.map((agent) => agentModuleKey(agent.key)),
      ...[createHackerNewsConnector(), createLemmyConnector()].map((connector) =>
        sourceModuleKey(connector.catalogKey),
      ),
      ...[createUkBankHolidaysCollector(), createUsFederalHolidaysCollector()].map((collector) =>
        pulseModuleKey(collector.catalogKey),
      ),
      pulseModuleKey(WIKIPEDIA_PAGEVIEWS_CATALOG_KEY),
      OVERTURE_MODULE_KEY,
      'robot:site-check',
      MAILBOX_MODULE_KEY,
    ];
    for (const key of keys) expect(moduleOf(key), key).toMatchObject({ switchable: true });
    expect(MODULES.filter((module) => module.switchable)).toHaveLength(keys.length);
  });

  it('refuses repeated keys, unknown dependencies and switches on loops', () => {
    const loop: ModulePassport = {
      key: 'loop:spend-guard',
      name: 'Сторож трат',
      kind: 'loop',
      version: 1,
      switchable: true,
      spends: false,
      uses: [],
      dependsOn: ['service:nowhere'],
    };
    expect(validateModules([loop, loop])).toEqual([
      'module loop:spend-guard cannot have a switch yet',
      'module loop:spend-guard is repeated',
      'module loop:spend-guard cannot have a switch yet',
      'module loop:spend-guard needs unknown service:nowhere',
      'module loop:spend-guard needs unknown service:nowhere',
    ]);
  });
});

describe('a module switch is a system control (ADR-0023)', () => {
  const control = createSystemControl(moduleControlKey('agent:researcher'), {
    id: systemControlIdSchema.parse('00000000-0000-7000-8000-0000000000aa'),
    actor: OWNER,
    at,
  });

  it('accepts only module keys of the registry shape', () => {
    expect(control.key).toBe('module:agent:researcher');
    expect(() => moduleControlKey('agent.researcher')).toThrow('Not a module key');
    expect(() => moduleControlKey('Agent:x')).toThrow('Not a module key');
    expect(AUTOMATION_CONTROL_ID).toBeDefined();
  });

  it('stops a switched-off module and tells the fuse from the owner', () => {
    expect(() => assertModuleRunning(undefined)).not.toThrow();
    expect(() => assertModuleRunning(control)).not.toThrow();
    const off = pauseSystem(control, 'выключен владельцем в /modules', { actor: OWNER, at });
    expect(() => assertModuleRunning(off)).toThrow(
      expect.objectContaining({ code: 'module_paused' }),
    );
    expect(moduleStateOf(undefined)).toBe('on');
    expect(moduleStateOf(control)).toBe('on');
    expect(moduleStateOf(off)).toBe('off');
    const fused = pauseSystem(control, 'fuse: 3 сбоя подряд', { actor: FUSE_ACTOR, at });
    expect(moduleStateOf(fused)).toBe('fused');
  });
});
