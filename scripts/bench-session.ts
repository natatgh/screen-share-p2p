import { effectiveSettings, initialAdaptation, nextAdaptation, nextGlobalAdaptation } from "../src/lib/adaptive-quality";
import { preferVideoCodec } from "../src/lib/codec-preference";
import { readPeerMetrics, type PeerMetrics, type StatsSnapshot } from "../src/lib/rtc-stats";
import { applyScreenSettings, contentHintForSettings, type StreamSettings } from "../src/lib/stream-quality";

type SessionOptions = { viewers: number; samples: number; warmup: number; settings: StreamSettings };
type SessionResult = { sentFps: number; receivedFps: number; size: string; uploadMbps: number; encodeMs: number; step: number; limits: string; codec: string };

const SAMPLE_MS = 2000;
const mean = (values: number[]) => values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10 : 0;

/** Scrolling blocks: detailed enough to cost bits, coherent enough to behave like a game or video. */
function movingTrack(settings: StreamSettings): MediaStreamTrack {
  const height = settings.resolution === "source" ? 1440 : settings.resolution;
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(height * 16 / 9), height });
  const tile = Object.assign(document.createElement("canvas"), { width: 512, height: 512 });
  const paint = tile.getContext("2d")!;
  for (let x = 0; x < 512; x += 32) for (let y = 0; y < 512; y += 32) {
    paint.fillStyle = `hsl(${(x * 7 + y * 13) % 360} 50% ${30 + (x * 3 + y * 5) % 40}%)`;
    paint.fillRect(x, y, 32, 32);
  }
  const context = canvas.getContext("2d")!;
  let frame = 0;
  setInterval(() => {
    frame++;
    for (let x = -512; x < canvas.width; x += 512) for (let y = -512; y < height; y += 512) context.drawImage(tile, x + frame * 5 % 512, y + frame * 3 % 512);
  }, 1000 / settings.frameRate);
  const track = canvas.captureStream(settings.frameRate).getVideoTracks()[0];
  track.contentHint = contentHintForSettings(settings);
  return track;
}

async function connect(track: MediaStreamTrack, settings: StreamSettings) {
  const local = new RTCPeerConnection();
  const remote = new RTCPeerConnection();
  local.onicecandidate = ({ candidate }) => { if (candidate) void remote.addIceCandidate(candidate); };
  remote.onicecandidate = ({ candidate }) => { if (candidate) void local.addIceCandidate(candidate); };
  remote.ontrack = ({ track: received }) => {
    const video = Object.assign(document.createElement("video"), { muted: true, srcObject: new MediaStream([received]) });
    document.body.append(video);
    void video.play();
  };
  const sender = local.addTrack(track);
  await applyScreenSettings(sender, settings);
  preferVideoCodec(local, settings.codec);
  await local.setLocalDescription(await local.createOffer());
  await remote.setRemoteDescription(local.localDescription!);
  await remote.setLocalDescription(await remote.createAnswer());
  await local.setRemoteDescription(remote.localDescription!);
  return { local, remote, sender, state: initialAdaptation, sent: undefined as StatsSnapshot | undefined, got: undefined as StatsSnapshot | undefined };
}

export async function runSession({ viewers, samples, warmup, settings }: SessionOptions): Promise<SessionResult> {
  const track = movingTrack(settings);
  const links = await Promise.all(Array.from({ length: viewers }, () => connect(track, settings)));
  let shared = initialAdaptation;
  const sentSamples: PeerMetrics[] = [];
  const receivedFps: number[] = [];
  for (let index = 0; index < samples; index++) {
    await new Promise((resolve) => setTimeout(resolve, SAMPLE_MS));
    const current: PeerMetrics[] = [];
    for (const link of links) {
      const sent = readPeerMetrics("viewer", "send", link.local.connectionState, await link.local.getStats(), link.sent);
      const got = readPeerMetrics("viewer", "receive", link.remote.connectionState, await link.remote.getStats(), link.got);
      link.sent = sent.snapshot; link.got = got.snapshot;
      current.push(sent.metrics);
      if (index >= warmup) receivedFps.push(got.metrics.fps ?? 0);
    }
    if (index >= warmup) sentSamples.push(...current);
    shared = nextGlobalAdaptation(shared, current, settings, Date.now());
    for (const [position, link] of links.entries()) {
      link.state = nextAdaptation(link.state, current[position], settings, Date.now());
      await applyScreenSettings(link.sender, effectiveSettings(settings, Math.max(shared.step, link.state.step) as 0 | 1 | 2));
    }
  }
  const last = sentSamples[sentSamples.length - 1];
  return {
    sentFps: mean(sentSamples.map((sample) => sample.encodedFps ?? 0)),
    receivedFps: mean(receivedFps),
    size: `${last.width}x${last.height}`,
    uploadMbps: Math.round(mean(sentSamples.map((sample) => sample.videoBitrateKbps ?? 0)) * viewers / 100) / 10,
    encodeMs: mean(sentSamples.map((sample) => sample.processingMs ?? 0)),
    step: Math.max(shared.step, ...links.map((link) => link.state.step)),
    limits: [...new Set(sentSamples.map((sample) => sample.qualityLimitationReason))].join(","),
    codec: last.codec ?? "?",
  };
}
