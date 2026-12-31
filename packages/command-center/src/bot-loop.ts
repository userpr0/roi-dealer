import type { Logger } from '@roi-dealer/observability';

/** A piece of work the bot repeats while it runs. */
export interface BotLoop {
  start(): void;
  stop(): Promise<void>;
}

/**
 * Runs `run` at once and then `intervalMs` after each end, never twice at the same time. A failed
 * run is logged with `failure` and the next one comes in its turn; `stop` waits for the current one.
 */
export function createBotLoop(options: {
  readonly logger: Logger;
  readonly intervalMs: number;
  readonly run: () => Promise<unknown>;
  readonly failure: string;
}): BotLoop {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> | undefined;
  let stopped = true;

  function schedule(delayMs: number): void {
    if (stopped) return;
    timer = setTimeout(() => {
      running = options
        .run()
        .catch((error: unknown) => {
          options.logger.error(options.failure, { error });
        })
        .finally(() => {
          running = undefined;
          schedule(options.intervalMs);
        });
    }, delayMs);
    timer.unref();
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      schedule(0);
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
