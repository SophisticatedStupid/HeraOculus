/**
 * HeraOculus Vercel serverless function — same-origin API proxy.
 *
 * Routes every /api/v1/* request to the FastAPI backend (BACKEND_URL, a
 * server-only environment variable) and injects the X-API-Key header from
 * HERAOCULUS_API_KEY (also server-only). The frontend never sees either
 * value and always calls same-origin /api/v1/*.
 *
 * Security properties:
 * - Only /api/v1/* paths and GET/POST methods are proxied (allowlisted).
 * - Path traversal (dot segments, encoded slashes) is rejected, and the final
 *   upstream URL is re-checked to stay under <BACKEND_URL>/api/v1/.
 * - Only an allowlist of request headers is forwarded (no cookies/Authorization).
 * - X-API-Key is injected server-side; it cannot be read or overridden by the browser.
 * - Upstream calls time out (PROXY_TIMEOUT_MS, default 55 s) with a JSON 504;
 *   an unreachable backend yields a JSON 502.
 * - X-Forwarded-For is forwarded so the backend rate limiter sees the real client
 *   IP (Vercel populates it from the TCP connection, overwriting any client
 *   spoofing attempt).
 * - Request/response bodies are streamed. Vercel caps function request bodies
 *   at ~4.5 MB, so larger uploads are rejected here with a JSON 413; the
 *   backend's own 35 MB limit only applies when it is called directly.
 * - The caller's query string is forwarded (except the rewrite's `path`).
 *
 * Deployed at api/index.ts with vercel.json rewrite:
 *   { "source": "/api/:path*", "destination": "/api/index?path=:path*" }
 *
 * Uses the Vercel fetch Web Standard (no @vercel/node dependency required).
 */

const ALLOWED_PREFIX = 'v1/';
const ALLOWED_METHODS = new Set(['GET', 'POST']);

// Vercel Functions hard request-body limit is 4.5 MB; keep a small margin for
// multipart framing.
export const PROXY_MAX_BODY_MB = 4.5;
export const PROXY_MAX_BODY_BYTES = Math.floor(PROXY_MAX_BODY_MB * 1024 * 1024);


// Upstream timeout. Keep it below the function's maxDuration so a slow
// backend yields a clean JSON 504 instead of a platform timeout.
const DEFAULT_PROXY_TIMEOUT_MS = 55_000;

function getProxyTimeoutMs(): number {
  const raw = Number(process.env.PROXY_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_PROXY_TIMEOUT_MS;
}

// Only these client request headers reach the backend. Cookies,
// Authorization, client-supplied X-API-Key and anything else are dropped.
const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'user-agent',
  'x-forwarded-for',
  'x-real-ip',
  'x-request-id',
];

// Upstream response headers that must not be copied: hop-by-hop headers, and
// content-encoding/content-length because Node fetch has already decompressed
// the body (copying them would make the browser decode it a second time).
const DROPPED_RESPONSE_HEADERS = [
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'set-cookie',
];

function jsonError(status: number, error: string, detail?: string): Response {
  return new Response(JSON.stringify(detail ? { error, detail } : { error }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Reject anything that could escape /api/v1 after URL normalisation:
 * dot segments (also percent-encoded), backslashes, empty segments, and
 * control characters. `path` is already percent-decoded by URLSearchParams.
 */
export function isSafeProxyPath(path: string): boolean {
  if (!path.startsWith(ALLOWED_PREFIX)) return false;
  if (/[\\\u0000-\u001f]/.test(path)) return false;
  if (/%2e|%2f|%5c/i.test(path)) return false;
  return path.split('/').every((seg, i, all) => {
    if (seg === '.' || seg === '..') return false;
    // Allow a single trailing slash only.
    return seg !== '' || i === all.length - 1;
  });
}

export async function handleRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.searchParams.get('path');

  // Path allowlist: only /api/v1/* is proxied, with no traversal segments.
  if (!path || !isSafeProxyPath(path)) {
    return jsonError(404, 'Not found');
  }

  // Method allowlist: only GET and POST.
  const method = request.method;
  if (!ALLOWED_METHODS.has(method)) {
    return jsonError(405, 'Method not allowed');
  }

  const backendUrl = process.env.BACKEND_URL;
  const apiKey = process.env.HERAOCULUS_API_KEY?.trim();
  if (!backendUrl || !apiKey) {
    return jsonError(500, 'Backend not configured');
  }

  // Forward the original query string (minus the rewrite's own `path` param).
  // The vercel.json rewrite merges the caller's query params into this URL, so
  // e.g. /api/v1/x?raster_type=categorical arrives as ?path=v1/x&raster_type=…
  const forwardedParams = new URLSearchParams(url.searchParams);
  forwardedParams.delete('path');
  const query = forwardedParams.toString();
  const base = backendUrl.replace(/\/+$/, '');
  const upstreamUrl = base + '/api/' + path + (query ? `?${query}` : '');

  // Defence in depth: after WHATWG normalisation the request must still target
  // <BACKEND_URL>/api/v1/ on the configured origin.
  const resolved = new URL(upstreamUrl);
  const baseUrl = new URL(base);
  const basePath = baseUrl.pathname.replace(/\/+$/, '');
  if (
    resolved.origin !== baseUrl.origin ||
    !resolved.pathname.startsWith(`${basePath}/api/v1/`)
  ) {
    return jsonError(404, 'Not found');
  }

  // Vercel Functions reject request bodies above ~4.5 MB with an opaque
  // platform error. Fail fast with a clear JSON 413 when the declared size
  // already exceeds the limit.
  const declaredLength = Number(request.headers.get('content-length') ?? '0');
  if (method !== 'GET' && Number.isFinite(declaredLength) && declaredLength > PROXY_MAX_BODY_BYTES) {
    return jsonError(
      413,
      'Payload too large',
      `Uploads through the hosted proxy are limited to ${PROXY_MAX_BODY_MB} MB.`
    );
  }

  // Build outgoing headers from an allowlist, then inject the server-side key.
  // X-Forwarded-For is set by Vercel from the TCP connection (overwriting any
  // client-supplied value), so the backend sees the real client IP.
  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set('x-api-key', apiKey);

  const controller = new AbortController();
  const timeoutMs = getProxyTimeoutMs();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const fetchInit: RequestInit = { method, headers, signal: controller.signal };
  if (method !== 'GET') {
    // Stream the request body (bounded by PROXY_MAX_BODY_BYTES above).
    // duplex is required by Node.js when a body is present.
    fetchInit.body = request.body as unknown as BodyInit;
    fetchInit.duplex = 'half';
  }

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(upstreamUrl, fetchInit);
  } catch (err) {
    clearTimeout(timer);
    if (controller.signal.aborted) {
      return jsonError(
        504,
        'Backend timeout',
        `The compute backend did not respond within ${Math.round(timeoutMs / 1000)} s.`
      );
    }
    return jsonError(502, 'Backend unreachable', 'The compute backend could not be reached.');
  }
  // Headers have arrived; the timer stays armed for the body stream so a
  // stalled response is still cut off, and is cleared once it is consumed.
  const responseHeaders = new Headers(upstreamResponse.headers);
  for (const name of DROPPED_RESPONSE_HEADERS) responseHeaders.delete(name);

  const body = upstreamResponse.body
    ? upstreamResponse.body.pipeThrough(
        new TransformStream({
          flush() {
            clearTimeout(timer);
          },
        })
      )
    : (clearTimeout(timer), null);

  return new Response(body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders,
  });
}

export default {
  fetch: handleRequest,
};
