/**
 * Minimal logger surface shared by the in-process cron tick functions, so the
 * former Inngest cron bodies (which used Inngest's `logger.info/warn/error`)
 * port without rewriting every call site.
 */
export interface TickLogger {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}
