const ALLOWED_AMOUNTS = new Set(["100", "200", "300"]);

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const amount = url.searchParams.get("am") || "100";

  if (!ALLOWED_AMOUNTS.has(amount)) {
    return new Response("Invalid amount", { status: 400 });
  }

  const pa = env.UPI_PA;
  const pn = env.UPI_PN || "Support";

  if (!pa) {
    return new Response("Support payment is not configured", { status: 503 });
  }

  const params = new URLSearchParams({
    pa,
    pn,
    tn: "Deforestation Scanner support",
    am: amount,
    cu: "INR",
  });

  return new Response(null, {
    status: 302,
    headers: {
      Location: `upi://pay?${params.toString()}`,
      "Cache-Control": "no-store",
    },
  });
}
