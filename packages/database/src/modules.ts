import type { SystemControl } from '@roi-dealer/domain';
import { translated } from './errors.js';
import type { Executor } from './executor.js';
import type { Row } from './executor.js';
import { systemControlsTable } from './tables.js';

/*
 * The switches of the modules (phase 41, ADR-0023, migration 0034): rows of `system_controls`
 * keyed `module:<kind>:<name>`, written through the versioned repository like the kill switch.
 * No row: the module is on. These queries only read them.
 */

export interface ModuleQueries {
  /** The switch of a module by its key (`agent:researcher`); undefined when never switched. */
  control(moduleKey: string): Promise<SystemControl | undefined>;
  /** Every module switch, by module key. */
  controls(): Promise<ReadonlyMap<string, SystemControl>>;
}

const MODULE_PREFIX = 'module:';

function readControl(row: Row): SystemControl {
  return systemControlsTable.schema.parse(systemControlsTable.fromRow(row, {}));
}

export function createModuleQueries(executor: Executor): ModuleQueries {
  return {
    control: (moduleKey) =>
      translated(async () => {
        const rows = await executor<Row[]>`
          select * from system_controls where key = ${MODULE_PREFIX + moduleKey}
        `;
        const [row] = rows;
        return row === undefined ? undefined : readControl(row);
      }),

    controls: () =>
      translated(async () => {
        const rows = await executor<Row[]>`
          select * from system_controls where key like 'module:%' order by key
        `;
        return new Map(
          rows.map((row) => {
            const control = readControl(row);
            return [control.key.slice(MODULE_PREFIX.length), control] as const;
          }),
        );
      }),
  };
}
