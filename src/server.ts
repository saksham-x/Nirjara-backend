import type { Server } from 'node:http';

import { createApp } from '@/app.js';
import { config } from '@/config/index.js';
import { connectDatabase, disconnectDatabase } from '@/config/database.js';
import { markShuttingDown } from '@/core/lifecycle.js';
import { flushLogger, logger } from '@/core/logger.js';
import { registerProcessErrorHandlers } from '@/core/process-handlers.js';

/** How long in-flight requests get to finish before the process is killed. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

/**
 * Must exceed the idle timeout of any upstream load balancer (60s is the common
 * default), otherwise Node can close a keep-alive socket at the same moment the
 * proxy sends a request down it, producing sporadic 502s.
 */
const KEEP_ALIVE_TIMEOUT_MS = 65_000;
const HEADERS_TIMEOUT_MS = 66_000;

let shutdownInProgress = false;

function shutdown(server: Server, signal: string): void {
  /* A second Ctrl-C (or a SIGTERM followed by SIGINT) must not restart the
     sequence and double-close the server. */
  if (shutdownInProgress) {
    logger.warn({ signal }, 'Shutdown already in progress');
    return;
  }
  shutdownInProgress = true;

  /* Flip readiness to 503 first. A load balancer polling /health/ready stops
     sending new work while the requests already in flight are still served. */
  markShuttingDown();
  logger.info({ signal, timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'Shutdown signal received — draining');

  /* Hard deadline. A single wedged request must not keep a container alive
     past the orchestrator's own grace period, where it would be SIGKILLed
     with no chance to log why. */
  const forceExitTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out — forcing exit');
    void flushLogger().finally(() => {
      process.exit(1);
    });
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  void (async () => {
    try {
      /* server.close stops accepting new connections and resolves once all
         in-flight requests have completed. */
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });

      /* Without this, idle keep-alive sockets hold the server open until they
         time out and `close` never resolves in time. Active connections are
         left alone so their requests can finish. */
      server.closeIdleConnections();

      await closed;
      logger.info('HTTP server closed');

      await disconnectDatabase();

      clearTimeout(forceExitTimer);
      logger.info('Shutdown complete');
      await flushLogger();
      process.exit(0);
    } catch (error) {
      clearTimeout(forceExitTimer);
      logger.error({ err: error }, 'Error during shutdown');
      await flushLogger();
      process.exit(1);
    }
  })();
}

async function start(): Promise<void> {
  /* Registered before anything else can throw. */
  registerProcessErrorHandlers();

  /* Connect before listening. Binding the port first would let an orchestrator
     mark the instance healthy and route traffic to it while it still has no
     database — better to fail loudly and never accept a request. */
  await connectDatabase();

  const app = createApp();

  const server = app.listen(config.port, () => {
    /* `env` is not repeated here: the logger's base already stamps it on every
       line, and pino-pretty filters the duplicate out of dev output anyway. */
    logger.info({ port: config.port, nodeVersion: process.version }, 'Server listening');
  });

  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;

  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      logger.fatal({ port: config.port }, `Port ${String(config.port)} is already in use`);
    } else {
      logger.fatal({ err: error }, 'HTTP server error');
    }
    void flushLogger().finally(() => {
      process.exit(1);
    });
  });

  /* SIGTERM: orchestrators and `docker stop`. SIGINT: Ctrl-C in a terminal. */
  process.on('SIGTERM', () => {
    shutdown(server, 'SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown(server, 'SIGINT');
  });
}

start().catch((error: unknown) => {
  logger.fatal({ err: error }, 'Failed to start server');
  void flushLogger().finally(() => {
    process.exit(1);
  });
});
