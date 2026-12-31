import type { PeerMetrics } from "./rtc-stats";
import { encodingForSettings, type StreamFrameRate, type StreamResolution, type StreamSettings } from "./stream-quality";

export type AdaptationState = {
  step: 0 | 1 | 2;
  bad: number;
  good: number;
  lastChange: number;
  /** Healthy samples required before raising quality; grows when a raise fails quickly. */
  hold: number;
  lastRaise: number;
  minRttMs: number | null;
  estimateKbps: number | null;
};

const BAD_SAMPLES = 3;
const MIN_HOLD = 15;
const MAX_HOLD = 120;
const CHANGE_COOLDOWN_MS = 10_000;
const FAILED_RAISE_WINDOW_MS = 60_000;
const LOSS_LIMIT_PERCENT = 3;
const RTT_LIMIT_MS = 250;
const RTT_GROWTH_LIMIT = 3;
const CONGESTED_CEILING_RATIO = 0.5;
const RISING_ESTIMATE_RATIO = 1.05;

export const initialAdaptation: AdaptationState = {
  step: 0, bad: 0, good: 0, lastChange: 0, hold: MIN_HOLD, lastRaise: 0, minRttMs: null, estimateKbps: null,
};

const RESOLUTION_LADDER: StreamResolution[] = ["source", 1080, 720, 540];

function lowerResolution(resolution: StreamResolution, levels: number): StreamResolution {
  const index = RESOLUTION_LADDER.indexOf(resolution) + levels;
  return RESOLUTION_LADDER[Math.min(index, RESOLUTION_LADDER.length - 1)];
}

function capFrameRate(frameRate: StreamFrameRate, limit: StreamFrameRate): StreamFrameRate {
  return Math.min(frameRate, limit) as StreamFrameRate;
}

/** Each mode gives up first what it does not promise: "detail" drops FPS, the others drop resolution. */
export function effectiveSettings(preferred: StreamSettings, step: AdaptationState["step"]): StreamSettings {
  if (step === 0) return preferred;
  const { mode, resolution, frameRate } = preferred;
  if (mode === "detail") {
    const reduced = capFrameRate(frameRate, step === 1 && frameRate === 60 ? 30 : 15);
    return { ...preferred, frameRate: reduced, resolution: step === 2 || reduced === frameRate ? lowerResolution(resolution, 1) : resolution };
  }
  const keepsFrameRate = mode === "smooth" && step === 1;
  return { ...preferred, resolution: lowerResolution(resolution, step), frameRate: keepsFrameRate ? frameRate : capFrameRate(frameRate, 30) };
}

/**
 * Chromium reports "bandwidth" even when the only limit is our own maxBitrate. It is congestion only
 * when the transport estimate is far below that ceiling and is no longer growing.
 */
function isCongested(state: AdaptationState, metrics: PeerMetrics, effective: StreamSettings, budgetBps?: number): boolean {
  const estimate = metrics.availableOutgoingKbps ?? null;
  if (metrics.qualityLimitationReason !== "bandwidth" || estimate === null) return false;
  const ceilingKbps = Math.min(encodingForSettings(effective).maxBitrate ?? Infinity, budgetBps ?? Infinity) / 1000;
  const rising = state.estimateKbps !== null && estimate > state.estimateKbps * RISING_ESTIMATE_RATIO;
  return !rising && estimate < ceilingKbps * CONGESTED_CEILING_RATIO;
}

/** A long but steady route is not congestion; a queue building up over the best RTT seen is. */
function isDelayed(rttMs: number | null, minRttMs: number | null): boolean {
  return rttMs !== null && minRttMs !== null && rttMs >= Math.max(RTT_LIMIT_MS, minRttMs * RTT_GROWTH_LIMIT);
}

function lowerStep(state: AdaptationState, now: number): AdaptationState {
  const raiseFailed = state.lastRaise > 0 && now - state.lastRaise < FAILED_RAISE_WINDOW_MS;
  const hold = raiseFailed ? Math.min(state.hold * 2, MAX_HOLD) : MIN_HOLD;
  return { ...state, step: (state.step + 1) as 1 | 2, bad: 0, good: 0, lastChange: now, hold };
}

export function nextAdaptation(
  previous: AdaptationState,
  metrics: PeerMetrics,
  preferred: StreamSettings,
  now: number,
  budgetBps?: number,
): AdaptationState {
  const effective = effectiveSettings(preferred, previous.step);
  const rttMs = metrics.rttMs ?? null;
  const minRttMs = rttMs === null ? previous.minRttMs : Math.min(rttMs, previous.minRttMs ?? Infinity);
  const state = { ...previous, minRttMs, estimateKbps: metrics.availableOutgoingKbps ?? previous.estimateKbps };
  const encoded = metrics.encodedFps ?? metrics.fps;
  const captured = metrics.captureFps;
  const encodeBad = captured !== null && captured >= effective.frameRate * 0.8 && encoded !== null && encoded < effective.frameRate * 0.75;
  const bad = metrics.qualityLimitationReason === "cpu" || isCongested(previous, metrics, effective, budgetBps)
    || (metrics.lossPercent ?? 0) >= LOSS_LIMIT_PERCENT || isDelayed(rttMs, minRttMs) || encodeBad;
  const ready = now - state.lastChange >= CHANGE_COOLDOWN_MS;
  if (bad) {
    const count = state.bad + 1;
    if (ready && count >= BAD_SAMPLES && state.step < 2) return lowerStep(state, now);
    return { ...state, bad: count, good: 0 };
  }
  // A slow source is healthy when the encoder keeps up with it. No frames at all prove nothing either way.
  const expected = Math.min(effective.frameRate, captured ?? effective.frameRate);
  if (!encoded || expected <= 0 || encoded < expected * 0.8) return { ...state, bad: 0 };
  const count = state.good + 1;
  if (ready && count >= state.hold && state.step > 0) {
    return { ...state, step: (state.step - 1) as 0 | 1, bad: 0, good: 0, lastChange: now, lastRaise: now };
  }
  return { ...state, bad: 0, good: count };
}

/** Only CPU pressure justifies slowing the capture shared by every viewer; network trouble stays per viewer. */
export function nextGlobalAdaptation(state: AdaptationState, senders: PeerMetrics[], preferred: StreamSettings, now: number): AdaptationState {
  const overloaded = senders.find((sample) => sample.qualityLimitationReason === "cpu");
  const sample = overloaded ?? senders[0];
  if (!sample) return state;
  const produced = overloaded ? sample.encodedFps : sample.captureFps;
  return nextAdaptation(state, {
    ...sample, qualityLimitationReason: overloaded ? "cpu" : "none", rttMs: null, lossPercent: null,
    availableOutgoingKbps: null, encodedFps: produced, fps: produced,
  }, preferred, now);
}

/** Physical uplink capacity cannot be inferred by adding or dividing per-peer
 * bandwidth estimates. Share an explicit user ceiling; otherwise Chromium owns it.
 */
export function sharedBitrateBudget(samples: PeerMetrics[], totalMbps?: number): number | undefined {
  const senders = samples.filter((item) => item.direction === "send" && item.connection === "connected");
  return totalMbps && Number.isFinite(totalMbps) && totalMbps > 0 && senders.length
    ? Math.floor(totalMbps * 1_000_000 * 0.8 / senders.length) : undefined;
}
