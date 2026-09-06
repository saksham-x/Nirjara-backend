import dotenv from 'dotenv';
import { z } from 'zod';

/**
 * Loads .env into process.env before anything is read.
 *
 * `quiet` suppresses dotenv's startup banner so it does not interleave with our
 * own structured logs. Real deployments (containers, PaaS) inject env vars
 * directly and simply have no .env file, which dotenv treats as a no-op.
 */
dotenv.config({ quiet: true });

/** Split a comma-separated env var into a trimmed, non-empty list. */
const csvToList = (value: string): string[] =>
  value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  PORT: z.coerce
    .number()
    .int('must be an integer')
    .min(1, 'must be between 1 and 65535')
    .max(65535, 'must be between 1 and 65535')
    .default(4000),

  /**
   * Deliberately validated by scheme only, not by shape. Development uses a
   * local single-node replica set and production will use a hosted cluster;
   * both must pass without a code change.
   */
  MONGODB_URI: z
    .string()
    .min(1, 'must not be empty')
    .refine(
      (uri) => uri.startsWith('mongodb://') || uri.startsWith('mongodb+srv://'),
      'must start with mongodb:// or mongodb+srv://',
    ),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  /**
   * Comma-separated allowed browser origins, e.g.
   * "http://localhost:5173,https://admin.nirjara.com".
   * A single "*" allows any origin. Empty means no cross-origin browser access.
   */
  CORS_ORIGINS: z.string().default('').transform(csvToList),

  /**
   * Rate limiting. Both tiers share one window so that 'requests per window' is
   * a single number a reader has to hold in their head; only the ceiling
   * differs. These are environment variables rather than constants because the
   * right ceiling is a deployment question — a single-branch shop whose staff
   * all sit behind one office IP and a public marketing site do not want the
   * same number.
   */
  RATE_LIMIT_WINDOW_MS: z.coerce
    .number()
    .int('must be an integer')
    .min(1000, 'must be at least 1000')
    .default(15 * 60 * 1000),

  /** Ceiling for admin traffic. Generous: staff click a lot, and from B1 these
   *  requests are authenticated, so the limiter is a backstop and not the
   *  primary defence. */
  RATE_LIMIT_MAX: z.coerce
    .number()
    .int('must be an integer')
    .min(1, 'must be at least 1')
    .default(300),

  /** Ceiling for unauthenticated public endpoints (booking and enquiry forms).
   *  Strict: these are write endpoints anyone on the internet can reach, and a
   *  human filling in a form does not need more than a handful of attempts. */
  RATE_LIMIT_STRICT_MAX: z.coerce
    .number()
    .int('must be an integer')
    .min(1, 'must be at least 1')
    .default(10),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  /**
   * The logger is not usable here: it is configured *from* this module, so at
   * this point it does not exist yet. console.error is the deliberate exception.
   *
   * Every problem is reported at once, so a misconfigured deploy is fixed in one
   * pass instead of one restart per missing variable. Values are never echoed
   * back, only variable names and reasons, to keep secrets out of crash logs.
   */
  const lines = parsed.error.issues.map((issue) => {
    const name = issue.path.join('.') || '(root)';
    const isMissing = process.env[name] === undefined || process.env[name] === '';
    return isMissing ? `  - ${name}: missing or empty (required)` : `  - ${name}: ${issue.message}`;
  });

  console.error(
    [
      '',
      'Invalid environment configuration. The server will not start.',
      '',
      ...lines,
      '',
      'Copy .env.example to .env and fill in the values above.',
      '',
    ].join('\n'),
  );
  process.exit(1);
}

const env = parsed.data;

/**
 * The single source of truth for configuration.
 *
 * Frozen so a stray assignment at runtime fails loudly instead of silently
 * changing behaviour, and typed so consumers get autocomplete rather than
 * stringly-typed `process.env` lookups. No other module reads process.env.
 */
export const config = Object.freeze({
  env: env.NODE_ENV,
  isDevelopment: env.NODE_ENV === 'development',
  isProduction: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',

  port: env.PORT,
  logLevel: env.LOG_LEVEL,

  mongoUri: env.MONGODB_URI,

  corsOrigins: Object.freeze(env.CORS_ORIGINS),

  rateLimit: Object.freeze({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX,
    strictMax: env.RATE_LIMIT_STRICT_MAX,
  }),
});

export type AppConfig = typeof config;
