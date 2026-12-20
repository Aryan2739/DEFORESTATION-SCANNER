/**
 * Cloudflare Pages Function: /api/hansen?file=<filename>
 * Streaming byte-range proxy for official Hansen Global Forest Change (GFC) GeoTIFF tiles.
 */

const HANSEN_BASE = "https://storage.googleapis.com/earthenginepartners-hansen";
const HANSEN_FILE_RE =
  /^Hansen_(GFC-20\d{2}-v1\.\d{1,2})_(lossyear|treecover2000)_([0-8]0[NS])_((?:0\d|1[0-8])0[EW])\.tif$/;
const RANGE_HEADER_RE = /^bytes=\d*-\d*(?:,\s*\d*-\d*)*$/;

const PRESERVED_HEADERS = [
  "content-range",
  "content-length",
  "accept-ranges",
  "content-type",
  "etag",
];

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
  };
}

export async function onRequest(context) {
  const { request } = context;
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(),
        "Access-Control-Max-Age": "86400",
      },
    });
  }

  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: {
        ...corsHeaders(),
        Allow: "GET, HEAD, OPTIONS",
      },
    });
  }

  const reqUrl = new URL(request.url);
  const file = reqUrl.searchParams.get("file") || "";
  const match = HANSEN_FILE_RE.exec(file);
  if (!match) {
    return new Response(
      JSON.stringify({ error: "Invalid or unsupported Hansen GFC tile filename." }),
      {
        status: 400,
        headers: {
          ...corsHeaders(),
          "Content-Type": "application/json",
        },
      }
    );
  }

  const version = match[1];
  const canonicalName = match[0];
  const upstreamUrl = `${HANSEN_BASE}/${version}/${canonicalName}`;

  const upstreamHeaders = new Headers();
  const range = request.headers.get("range");
  if (range && RANGE_HEADER_RE.test(range.trim())) {
    upstreamHeaders.set("Range", range.trim());
  }

  let upstream;
  try {
    upstream = await fetch(upstreamUrl, {
      method,
      headers: upstreamHeaders,
    });
  } catch {
    return new Response(
      JSON.stringify({ error: "Failed to reach upstream Hansen GFC dataset." }),
      {
        status: 502,
        headers: {
          ...corsHeaders(),
          "Content-Type": "application/json",
        },
      }
    );
  }

  const respHeaders = new Headers(corsHeaders());
  for (const name of PRESERVED_HEADERS) {
    const val = upstream.headers.get(name);
    if (val !== null) respHeaders.set(name, val);
  }
  respHeaders.set("Cache-Control", "public, max-age=86400");

  return new Response(method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: respHeaders,
  });
}
