import { pino, type Logger, type LoggerOptions } from 'pino';

import { config } from '@/config/index.js';
import { getRequestId } from '@/core/request-context.js';

/**
 * Anything matching these paths is replaced with [REDACTED] before it is
 * written. This is the last line of defence: call sites should not be logging
 * credentials in the first place, but one careless `logger.info({ body })` in a
 * future billing module should not leak a customer's password into a log
 * aggregator.
 *
 * pino redaction paths support a single-level `*` wildcard, so both the bare
 * key and the one-level-nested form are listed for the fields most likely to
 * arrive inside a wrapper object.
 */
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-auth-token"]',
  'res.headers["set-cookie"]',
  'headers.authorization',
  'headers.cookie',
  'authorization',
  'password',
  'currentPassword',
  'newPassword',
  'confirmPassword',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'otp',
  'secret',
  'apiKey',
  '*.authorization',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.confirmPassword',
  '*.passwordHash',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.otp',
  '*.secret',
  '*.apiKey',
];

const baseOptions: LoggerOptions = {
  level: config.logLevel,

  /** Replaces pino's default pid/hostname pair with fields that identify the deploy. */
  base: {
    service: 'nirjara-api',
    env: config.env,
    pid: process.pid,
  },

  /**
   * The AsyncLocalStorage bridge. Every log line emitted while handling a
   * request automatically carries its requestId, no matter how deep in the call
   * stack it was produced and without the caller knowing the context exists.
   */
  mixin() {
    const requestId = getRequestId();
    return requestId === undefined ? {} : { requestId };
  },

  redact: {
    paths: REDACT_PATHS,
    censor: '[REDACTED]',
  },

  /** ISO timestamps: log aggregators parse them, humans can read them. */
  timestamp: pino.stdTimeFunctions.isoTime,

  formatters: {
    /** `level: "info"` reads better in an aggregator than pino's default `level: 30`. */
    level: (label) => ({ level: label }),
  },
};

/**
 * Development gets pino-pretty, everything else gets newline-delimited JSON on
 * stdout.
 *
 * The transport is only referenced in development, so pino-pretty stays a
 * devDependency and never has to be installed on a production image. The
 * property is spread in conditionally rather than set to `undefined` because
 * `exactOptionalPropertyTypes` treats those as different things.
 *
 * `isDevelopment` rather than `!isProduction`: pino-pretty is a worker-thread
 * transport, and under the test runner that worker outlives the test file it
 * was created in, which shows up as a hung run or a "Tests closed successfully
 * but something prevents Vite server from exiting" warning. Tests want plain
 * JSON on stdout (and `LOG_LEVEL=silent`), not a pretty-printer.
 */
const options: LoggerOptions = config.isDevelopment
  ? {
      ...baseOptions,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:HH:MM:ss.l',
          ignore: 'pid,hostname,service,env',
          singleLine: false,
        },
      },
    }
  : baseOptions;

export const logger: Logger = pino(options);

/**
 * Best-effort flush before a deliberate process.exit().
 *
 * In development pino writes through a worker thread, and process.exit() can
 * cut it off mid-write, so the last (often most interesting) line is lost.
 * Bounded by a timeout so a wedged transport can never hang a shutdown.
 */
export function flushLogger(timeoutMs = 250): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref();

    try {
      logger.flush(() => {
        clearTimeout(timer);
        resolve();
      });
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

/**
 * Namespaced child logger for a subsystem, e.g. createLogger('database').
 * Children inherit redaction and the requestId mixin.
 */
export function createLogger(name: string): Logger {
  return logger.child({ module: name });
}
