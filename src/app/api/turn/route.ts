import { allowRequest, isForeignRequest } from "@/lib/turn-access";

// Mints short-lived Cloudflare Realtime TURN credentials (ADR 010). Falls back
// to STUN-only when the backend isn't configured, so local dev needs no setup.
const STUN_ONLY: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];
const TTL_SECONDS = 3600;
const UPSTREAM_TIMEOUT_MS = 2500;
const PRIVATE = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: Request) {
  if (isForeignRequest(request.headers)) return Response.json({ error: "Origem não autorizada." }, { status: 403, ...PRIVATE });
  const client = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
  if (!allowRequest(client)) return Response.json({ error: "Muitas solicitações." }, { status: 429, ...PRIVATE });
  const tokenId = process.env.CLOUDFLARE_TURN_TOKEN_ID;
  const apiToken = process.env.CLOUDFLARE_TURN_API_TOKEN;
  if (!tokenId || !apiToken) return Response.json({ iceServers: STUN_ONLY }, PRIVATE);

  try {
    const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${tokenId}/credentials/generate`, {
      method: "POST",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl: TTL_SECONDS }),
    });
    if (!response.ok) return Response.json({ iceServers: STUN_ONLY }, PRIVATE);
    const data = await response.json();
    const turn = data?.iceServers;
    if (!turn?.urls || !turn.username || !turn.credential) return Response.json({ iceServers: STUN_ONLY }, PRIVATE);
    return Response.json({ iceServers: [...STUN_ONLY, turn] }, PRIVATE);
  } catch {
    return Response.json({ iceServers: STUN_ONLY }, PRIVATE);
  }
}
