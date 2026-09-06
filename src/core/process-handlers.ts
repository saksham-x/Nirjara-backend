import { flushLogger, logger } from '@/core/logger.js';

/** Grace period for the log transport to write the final line before exiting. */
const FLUSH_TIMEOUT_MS = 250;

let registered = false;

function exitFatally(): void {
  /* Flush is bounded, so a stuck transport cannot prevent the exit. */
  void flushLogger(FLUSH_TIMEOUT_MS).finally(() => {
    process.exit(1);
  });
}

/**
 * Last-resort handlers for errors that escaped every try/catch.
 *
 * Both are treated as fatal and exit with code 1. That is deliberate: after an
 * uncaught exception the process state is unknown — a half-applied write, a
 * released lock, a connection in an undefined state — and a process manager
 * restarting a clean instance is safer than one that limps along serving
 * corrupt data. An unhandled rejection is handled the same way, matching Node's
 * own default since v15.
 *
 * Errors that are *expected* never reach here: they are thrown as ApiError and
 * handled by the error middleware.
 */
export function registerProcessErrorHandlers(): void {
  if (registered) {
    return;
  }
  registered = true;

  process.on('uncaughtException', (error: Error) => {
    logger.fatal({ err: error }, 'Uncaught exception — shutting down');
    exitFatally();
  });

  process.on('unhandledRejection', (reason: unknown) => {
    /* `reason` is whatever was rejected and is often not an Error, so it is
       normalised before logging to guarantee a usable stack. */
    const error = reason instanceof Error ? reason : new Error(String(reason));
    logger.fatal({ err: error }, 'Unhandled promise rejection — shutting down');
    exitFatally();
  });
}
