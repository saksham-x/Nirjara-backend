/**
 * Process lifecycle flag, kept in its own module so the readiness endpoint can
 * read it without importing the server (which would be a cycle).
 *
 * The point: the instant SIGTERM arrives, /health/ready must start failing so a
 * load balancer stops sending new traffic, while in-flight requests are still
 * allowed to finish. Liveness (/health) stays green — the process is not
 * broken, it is retiring.
 */
let shuttingDown = false;

export function markShuttingDown(): void {
  shuttingDown = true;
}

export function isShuttingDown(): boolean {
  return shuttingDown;
}
