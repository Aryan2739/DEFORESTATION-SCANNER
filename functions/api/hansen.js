/**
 * Cloudflare Pages Function: /api/hansen?file=<filename>
 * Hardened streaming byte-range proxy for official Hansen Global Forest Change (GFC) GeoTIFF tiles.
 */

const HANSEN_BASE = "https://storage.googleapis.com/earthenginepartners-hansen";
const HANSEN_FILE_RE =
  /^Hansen_(GFC-20\d{2}-v1\.\d{1,2})_(lossyear|treecover2000)_([0-8]0[NS])_((?:0\d|1[0-8])0[EW])\.tif$/;
const RANGE_HEADER_RE = /^bytes=(\d+)-(\d*)$/;
const UPSTREAM_TIMEOUT_MS = 15000;

const EXACT_ALLOWED_ORIGINS = new Set([
  "https://deforestation-scanner.tech",
  "https://www.deforestation-scanner.tech",
  "https://deforestation-scanner.pages.dev",
]);
const PAGES_PREVIEW_RE =
  /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.deforestation-scanner\.pages\.dev$/i;
const LOCALHOST_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;

const PRESERVED_HEADERS = [
  "content-range",
  "content-length",
  "accept-ranges",
  "content-type",
  "etag",
];

function isAllowedOrigin(origin) {
  if (!origin) return false;
  return (
    EXACT_ALLOWED_ORIGINS.has(origin) ||
    PAGES_PREVIEW_RE.test(origin) ||
    LOCALHOST_ORIGIN_RE.test(origin)
  );
}

function corsHeaders(allowedOrigin) {
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
  };
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
  }
  return headers;
}

function jsonError(status, message, allowedOrigin) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      ...corsHeaders(allowedOrigin),
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function validateRangeHeader(rawRange) {
  if (rawRange === null || rawRange === undefined) {
    return { valid: true, value: null };
  }
  const trimmed = rawRange.trim();
  const match = RANGE_HEADER_RE.exec(trimmed);
  if (!match) {
    return { valid: false, value: null };
  }
  if (match[2] !== "") {
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
      return { valid: false, value: null };
    }
  }
  return { valid: true, value: trimmed };
}

export async function onRequest(context) {
  const { request } = context;
  const method = request.method.toUpperCase();
  const reqOrigin = request.headers.get("origin");
  const allowedOrigin = isAllowedOrigin(reqOrigin) ? reqOrigin : null;

  if (reqOrigin && !allowedOrigin) {
    return jsonError(403, "Origin not allowed.", null);
  }

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(allowedOrigin),
        "Access-Control-Max-Age": "86400",
      },
    });
  }

  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: {
        ...corsHeaders(allowedOrigin),
        Allow: "GET, HEAD, OPTIONS",
        "Cache-Control": "no-store",
      },
    });
  }

  const reqUrl = new URL(request.url);
  const file = reqUrl.searchParams.get("file") || "";
  const match = HANSEN_FILE_RE.exec(file);
  if (!match) {
    return jsonError(400, "Invalid or unsupported Hansen GFC tile filename.", allowedOrigin);
  }

  const rangeCheck = validateRangeHeader(request.headers.get("range"));
  if (!rangeCheck.valid) {
    return jsonError(
      400,
      "Invalid Range header syntax. Expected format: bytes=<start>-<end> or bytes=<start>-.",
      allowedOrigin
    );
  }

  const version = match[1];
  const canonicalName = match[0];
  const upstreamUrl = `${HANSEN_BASE}/${version}/${canonicalName}`;

  const upstreamHeaders = new Headers();
  if (rangeCheck.value) {
    upstreamHeaders.set("Range", rangeCheck.value);
  }

  let upstream;
  try {
    upstream = await fetch(upstreamUrl, {
      method,
      headers: upstreamHeaders,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    return jsonError(
      isTimeout ? 504 : 502,
      isTimeout
        ? "Upstream Hansen GFC request timed out."
        : "Failed to reach upstream Hansen GFC dataset.",
      allowedOrigin
    );
  }

  const respHeaders = new Headers(corsHeaders(allowedOrigin));
  for (const name of PRESERVED_HEADERS) {
    const val = upstream.headers.get(name);
    if (val !== null) respHeaders.set(name, val);
  }
  const cacheable = upstream.status === 200 || upstream.status === 206;
  respHeaders.set("Cache-Control", cacheable ? "public, max-age=86400" : "no-store");

  return new Response(method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: respHeaders,
  });
}
