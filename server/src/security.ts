import cors from 'cors';
import type { ErrorRequestHandler, RequestHandler } from 'express';

/**
 * The page loads everything from its own origin, plus map pictures from OpenStreetMap.
 * Inline styles are allowed because React and the map library set style attributes.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tile.openstreetmap.org",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

/** Basic browser protections on every response: framing only by this site itself (the device preview), no type sniffing, a strict page policy. */
export function securityHeaders(options: { hsts: boolean }): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Location is only ever asked for by this site, when someone taps Near me.
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
    if (options.hsts) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    next();
  };
}

/**
 * Cross-site requests are refused unless an origin is listed in CORS_ORIGINS (comma separated),
 * for example a store app's web view. The site itself is always same-origin.
 */
export function corsFor(origins: string | undefined): RequestHandler {
  const allowed = (origins ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (allowed.length === 0) return (_req, _res, next) => next();
  return cors({ origin: allowed, credentials: true });
}

/** Turns unexpected errors into short JSON answers, never a stack trace. */
export const jsonErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status = Number(err?.status ?? err?.statusCode);
  if (status >= 400 && status < 500) {
    res.status(status).json({ error: status === 413 ? 'That request is too large' : 'That request could not be read' });
    return;
  }
  console.error('[oakdale-softball] Unhandled error:', err);
  res.status(500).json({ error: 'Something went wrong' });
};
