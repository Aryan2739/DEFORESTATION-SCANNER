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

  const upiUrl = `upi://pay?${params.toString()}`;

  if (url.searchParams.get("qr") === "1") {
    const qrRes = await fetch(
      `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=8&data=${encodeURIComponent(upiUrl)}`
    );
    if (!qrRes.ok) {
      return new Response("Could not generate QR", { status: 502 });
    }
    return new Response(qrRes.body, {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "no-store",
      },
    });
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: upiUrl,
      "Cache-Control": "no-store",
    },
  });
}
