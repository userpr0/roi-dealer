import { describe, expect, it } from 'vitest';
import { AGENT_TASKS } from '@roi-dealer/agents';
import { AI_TASKS, type AnyAiTask } from '@roi-dealer/ai-runtime';
import { AI_TASK_GUIDE } from '@roi-dealer/command-center';
import { JUDGE_TASKS } from '@roi-dealer/judges';
import { MEDIA_TASKS } from '@roi-dealer/media';
import { OPPORTUNITY_TASKS } from '@roi-dealer/opportunities';
import { OUTREACH_TASKS } from '@roi-dealer/outreach';
import { SIGNAL_TASKS } from '@roi-dealer/signals';
import { readFileSync } from 'node:fs';

/** The tasks the worker examines (`apps/worker/src/main.ts`). */
const TASKS: readonly AnyAiTask[] = [
  ...AI_TASKS,
  ...SIGNAL_TASKS,
  ...OPPORTUNITY_TASKS,
  ...AGENT_TASKS,
  ...JUDGE_TASKS,
  ...MEDIA_TASKS,
  ...OUTREACH_TASKS,
];

describe('the map of AI work (D-115)', () => {
  it('names every AI task of the system once, and nothing else', () => {
    const named = AI_TASK_GUIDE.map((item) => item.task);
    expect([...named].sort()).toEqual(TASKS.map((task) => task.name).sort());
    expect(new Set(named).size).toBe(named.length);
  });

  it('says of each one when it runs, what for and who checks it', () => {
    for (const item of AI_TASK_GUIDE) {
      for (const text of [item.title, item.department, item.when, item.why, item.check]) {
        expect(text.trim().length).toBeGreaterThan(3);
        expect(text.length).toBeLessThanOrEqual(140);
      }
    }
  });

  it('is described in the document of the prompt department with its present version', () => {
    const document = readFileSync(
      new URL('../../../docs/PROMPT_DEPARTMENT.md', import.meta.url),
      'utf8',
    );
    for (const task of TASKS) {
      expect(document).toMatch(new RegExp(`\`${task.name}\`[^\\n]*\\bv${String(task.version)}\\b`));
    }
  });
});
