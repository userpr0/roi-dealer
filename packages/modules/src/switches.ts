import type { Database, TransactionScope } from '@roi-dealer/database';
import {
  assertModuleRunning,
  createSystemControl,
  DomainError,
  moduleControlKey,
  pauseSystem,
  resumeSystem,
  systemControlIdSchema,
  toTimestamp,
  type Actor,
  type SystemControl,
  type Timestamp,
} from '@roi-dealer/domain';
import type { Logger } from '@roi-dealer/observability';
import { uuidv7 } from '@roi-dealer/shared';
import { moduleOf } from './registry.js';

/*
 * Switches and fuses of the modules (phase 41, ADR-0023). A switch is a `system_controls` row
 * keyed `module:<key>` — the same entity as the kill switch, with versions and events. The owner
 * switches a module on and off; its fuse only switches it off after failures in a row. The kill
 * switch still stops everything.
 */

/** The fuse acts as the system, like the spend guard: it may switch off, never on. */
export const FUSE_ACTOR: Actor = { type: 'system', id: 'fuse' };
/** Failed runs in a row that switch a module off. */
export const FUSE_FAILURES = 3;
/** The reason of a switch the fuse turned off starts with it. */
export const FUSE_REASON_PREFIX = 'fuse:';
const OWNER_REASON = 'выключен владельцем в /modules';

/** Right after the kill switch: throws `module_paused` when the module is switched off. */
export async function assertModuleOn(
  database: Pick<Database, 'modules'>,
  moduleKey: string,
): Promise<void> {
  assertModuleRunning(await database.modules.control(moduleKey));
}

export type ModuleState = 'on' | 'off' | 'fused';

export function moduleStateOf(control: SystemControl | undefined): ModuleState {
  if (control === undefined || control.status === 'running') return 'on';
  return control.reason?.startsWith(FUSE_REASON_PREFIX) === true ? 'fused' : 'off';
}

export interface ModuleChange {
  readonly moduleKey: string;
  readonly on: boolean;
  readonly actor: Actor;
  readonly at: Timestamp;
  /** Why it is switched off; default: by the owner in /modules. */
  readonly reason?: string | undefined;
}

/**
 * Turns a module on or off inside a transaction or an owner command; false when it already was.
 * Only the owner turns a module on (the domain refuses anyone else).
 */
export async function switchModuleIn(
  scope: Pick<TransactionScope, 'modules' | 'repositories'>,
  change: ModuleChange,
): Promise<boolean> {
  if (moduleOf(change.moduleKey)?.switchable !== true) {
    throw new DomainError('invariant_violation', 'This module has no switch', {
      module: change.moduleKey,
    });
  }
  const context = { actor: change.actor, at: change.at };
  let control = await scope.modules.control(change.moduleKey);
  if (change.on) {
    if (control === undefined || control.status === 'running') return false;
    await scope.repositories.systemControls.update(resumeSystem(control, context), change.actor);
    return true;
  }
  if (control === undefined) {
    control = createSystemControl(moduleControlKey(change.moduleKey), {
      id: systemControlIdSchema.parse(uuidv7()),
      ...context,
    });
    await scope.repositories.systemControls.insert(control);
  }
  if (control.status === 'paused') return false;
  await scope.repositories.systemControls.update(
    pauseSystem(control, change.reason ?? OWNER_REASON, context),
    change.actor,
  );
  return true;
}

export interface Fuse {
  /** Records a run of a module: a success resets the count, the 3rd failure in a row trips it. */
  record(moduleKey: string, ok: boolean): Promise<void>;
}

/**
 * The fuse of the modules one scheduler runs. The count lives in memory: a restart begins anew,
 * and the watchdog tells the owner about a service that stopped. A module without a switch is
 * never tripped.
 */
export function createFuse(deps: {
  readonly database: Database;
  readonly logger: Logger;
  readonly now?: (() => number) | undefined;
}): Fuse {
  const failures = new Map<string, number>();
  const now = deps.now ?? Date.now;
  return {
    async record(moduleKey, ok) {
      if (ok) {
        failures.delete(moduleKey);
        return;
      }
      const count = (failures.get(moduleKey) ?? 0) + 1;
      if (count < FUSE_FAILURES) {
        failures.set(moduleKey, count);
        return;
      }
      failures.delete(moduleKey);
      if (moduleOf(moduleKey)?.switchable !== true) return;
      try {
        const at = toTimestamp(new Date(now()));
        const tripped = await deps.database.transaction(
          (scope) =>
            switchModuleIn(scope, {
              moduleKey,
              on: false,
              actor: FUSE_ACTOR,
              at,
              reason: `${FUSE_REASON_PREFIX} ${String(FUSE_FAILURES)} сбоя подряд`,
            }),
          { correlationId: `fuse-${moduleKey}` },
        );
        if (tripped) {
          deps.logger.warn('module switched off by its fuse', {
            module: moduleKey,
            failures: FUSE_FAILURES,
          });
        }
      } catch (error) {
        deps.logger.error('module fuse failed', {
          module: moduleKey,
          code: error instanceof DomainError ? error.code : 'unknown',
        });
      }
    },
  };
}
