import assert from "node:assert/strict";
import test from "node:test";
import { effectiveSettings, initialAdaptation, nextAdaptation, nextGlobalAdaptation, type AdaptationState } from "../src/lib/adaptive-quality";
import type { PeerMetrics } from "../src/lib/rtc-stats";
import type { StreamSettings } from "../src/lib/stream-quality";

const preferred: StreamSettings = { mode: "balanced", resolution: 1080, frameRate: 30 };
const stable = { direction: "send", connection: "connected", fps: 30, encodedFps: 30, captureFps: 30,
  lossPercent: 0, rttMs: 10, qualityLimitationReason: "none" } as PeerMetrics;

test("reduces one viewer after persistent encoder pressure and recovers slowly", () => {
  let state = { ...initialAdaptation };
  const slow = { ...stable, encodedFps: 16, fps: 16, qualityLimitationReason: "cpu" };
  state = nextAdaptation(state, slow, preferred, 12_000);
  state = nextAdaptation(state, slow, preferred, 14_000);
  assert.equal(state.step, 0);
  state = nextAdaptation(state, slow, preferred, 16_000);
  assert.equal(state.step, 1);
  assert.deepEqual(effectiveSettings(preferred, state.step), { ...preferred, resolution: 720 });
  for (let i = 0; i < 14; i++) state = nextAdaptation(state, stable, preferred, 18_000 + i * 2_000);
  assert.equal(state.step, 1);
  state = nextAdaptation(state, stable, preferred, 46_000);
  assert.equal(state.step, 0);
});

test("does not punish an encoder when the capture source itself runs slowly", () => {
  let state = { ...initialAdaptation };
  const slowSource = { ...stable, captureFps: 16, encodedFps: 16, fps: 16 };
  for (let i = 0; i < 5; i++) state = nextAdaptation(state, slowSource, preferred, 12_000 + i * 2_000);
  assert.equal(state.step, 0);
});

test("each mode gives up what it does not promise, never above the manual ceiling", () => {
  const at = (settings: Partial<StreamSettings>, step: 1 | 2) => {
    const { resolution, frameRate } = effectiveSettings({ ...preferred, ...settings }, step);
    return [resolution, frameRate];
  };
  assert.deepEqual(at({ mode: "smooth", frameRate: 60 }, 1), [720, 60]);
  assert.deepEqual(at({ mode: "smooth", frameRate: 60 }, 2), [540, 30]);
  assert.deepEqual(at({ frameRate: 60 }, 1), [720, 30]);
  assert.deepEqual(at({}, 2), [540, 30]);
  assert.deepEqual(at({ resolution: "source" }, 1), [1080, 30]);
  assert.deepEqual(at({ mode: "detail", frameRate: 60 }, 1), [1080, 30]);
  assert.deepEqual(at({ mode: "detail" }, 2), [720, 15]);
  assert.deepEqual(at({ mode: "detail", frameRate: 15 }, 1), [720, 15]);
  assert.deepEqual(at({ resolution: 720, frameRate: 15 }, 2), [540, 15]);
});

const run = (from: AdaptationState, sample: Partial<PeerMetrics>, count: number, start: number, settings = preferred) => {
  let state = from;
  for (let i = 0; i < count; i++) state = nextAdaptation(state, { ...stable, ...sample }, settings, start + i * 2_000);
  return state;
};

test("hitting our own bitrate ceiling is not congestion", () => {
  const smooth: StreamSettings = { mode: "smooth", resolution: 1080, frameRate: 60 };
  const capped = { qualityLimitationReason: "bandwidth", availableOutgoingKbps: 6_300, encodedFps: 60, captureFps: 60 };
  assert.equal(run(initialAdaptation, capped, 20, 12_000, smooth).step, 0);
});

test("a low estimate reduces quality, but not while it is still ramping up", () => {
  assert.equal(run(initialAdaptation, { qualityLimitationReason: "bandwidth", availableOutgoingKbps: 900 }, 5, 12_000).step, 1);
  let state = initialAdaptation;
  for (let i = 0; i < 6; i++) state = nextAdaptation(state, { ...stable, qualityLimitationReason: "bandwidth", availableOutgoingKbps: 300 * 1.3 ** i }, preferred, 12_000 + i * 2_000);
  assert.equal(state.step, 0);
});

test("a manual upload ceiling is not mistaken for congestion", () => {
  let state = initialAdaptation;
  for (let i = 0; i < 6; i++) state = nextAdaptation(state, { ...stable, qualityLimitationReason: "bandwidth", availableOutgoingKbps: 1_500 }, preferred, 12_000 + i * 2_000, 1_000_000);
  assert.equal(state.step, 0);
});

test("a steady long route is fine; delay growing over the best RTT is not", () => {
  assert.equal(run(initialAdaptation, { rttMs: 260 }, 10, 12_000).step, 0);
  const settled = run(initialAdaptation, { rttMs: 40 }, 3, 12_000);
  assert.equal(run(settled, { rttMs: 400 }, 3, 20_000).step, 1);
});

test("recovers while showing slow or intermittently static content", () => {
  const reduced = { ...initialAdaptation, step: 1 as const };
  assert.equal(run(reduced, { captureFps: 8, encodedFps: 8, fps: 8 }, 15, 12_000).step, 0);
  const partial = run(reduced, {}, 10, 12_000);
  const paused = run(partial, { captureFps: 0, encodedFps: 0, fps: 0 }, 10, 40_000);
  assert.equal(paused.step, 1);
  assert.equal(run(paused, {}, 5, 60_000).step, 0);
});

test("a raise that fails right away waits longer before the next attempt", () => {
  const raised = run({ ...initialAdaptation, step: 1 }, {}, 15, 12_000);
  assert.equal(raised.step, 0);
  const failed = run(raised, { qualityLimitationReason: "cpu" }, 6, 42_000);
  assert.equal(failed.step, 1);
  assert.equal(failed.hold, 30);
});

test("shared capture slows down only for CPU and recovers when the bitrate ceiling is the limit", () => {
  const go = (from: AdaptationState, sample: Partial<PeerMetrics>, count: number, start: number) => {
    let state = from;
    for (let i = 0; i < count; i++) state = nextGlobalAdaptation(state, [{ ...stable, ...sample }], preferred, start + i * 2_000);
    return state;
  };
  assert.equal(go(initialAdaptation, { lossPercent: 20, rttMs: 900, encodedFps: 5 }, 10, 12_000).step, 0);
  const reduced = go(initialAdaptation, { qualityLimitationReason: "cpu" }, 3, 12_000);
  assert.equal(reduced.step, 1);
  assert.equal(go(reduced, { qualityLimitationReason: "bandwidth" }, 15, 18_000).step, 0);
  assert.equal(nextGlobalAdaptation(reduced, [], preferred, 99_000), reduced);
});
