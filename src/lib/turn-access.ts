const WINDOW_MS = 60_000;
const MAX_REQUESTS = 20;
const MAX_CLIENTS = 5_000;

const recent = new Map<string, { start: number; count: number }>();

/** Best effort: state is per server instance. A platform firewall rule is still the real limit. */
export function allowRequest(client: string, now = Date.now()): boolean {
  const entry = recent.get(client);
  if (!entry || now - entry.start >= WINDOW_MS) {
    if (recent.size >= MAX_CLIENTS) recent.clear();
    recent.set(client, { start: now, count: 1 });
    return true;
  }
  recent.set(client, { ...entry, count: entry.count + 1 });
  return entry.count < MAX_REQUESTS;
}

/** Stops other sites from spending this project's TURN quota. The desktop main process sends neither header. */
export function isForeignRequest(headers: Headers): boolean {
  if (headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).host !== headers.get("host"); } catch { return true; }
}
