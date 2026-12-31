const APP_URL = "https://screen-share-p2p.vercel.app";
const TIMEOUT_MS = 3000;

/** Runs in the main process: the renderer has a file:// origin, which the API refuses. Empty means "use STUN". */
export async function fetchTurnServers(baseUrl = process.env.NEXT_PUBLIC_APP_URL || APP_URL): Promise<unknown[]> {
  try {
    const response = await fetch(`${baseUrl}/api/turn`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return [];
    const data = await response.json() as { iceServers?: unknown } | null;
    return Array.isArray(data?.iceServers) ? data.iceServers : [];
  } catch { return []; } // Offline or slow: the room still opens with STUN only.
}
