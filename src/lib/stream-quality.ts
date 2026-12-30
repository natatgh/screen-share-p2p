import type { VideoCodec } from "./codec-preference";
export type StreamMode = "balanced" | "smooth" | "detail";
/** 540 is only reached by automatic adaptation. */
export type StreamResolution = 540 | 720 | 1080 | "source";
export type StreamFrameRate = 15 | 30 | 60;
export type StreamSettings = {
  mode: StreamMode;
  resolution: StreamResolution;
  frameRate: StreamFrameRate;
  /** Optional measured upload ceiling shared by all viewers, in Mbps. */
  uploadBudgetMbps?: number;
  codec?: VideoCodec;
};

export const defaultStreamSettings: StreamSettings = {
  mode: "balanced",
  resolution: 1080,
  frameRate: 30,
};

const bitrateLimits: Record<StreamResolution, Record<StreamFrameRate, number>> = {
  540: { 15: 800_000, 30: 1_500_000, 60: 2_500_000 },
  720: { 15: 1_500_000, 30: 3_000_000, 60: 5_000_000 },
  1080: { 15: 3_000_000, 30: 5_000_000, 60: 9_000_000 },
  source: { 15: 4_000_000, 30: 8_000_000, 60: 14_000_000 },
};

export function contentHintForSettings(settings: StreamSettings): "text" | "detail" | "motion" {
  if (settings.mode === "smooth") return "motion";
  if (settings.mode === "detail") return "text";
  return "detail";
}

export function captureConstraintsForSettings(settings: StreamSettings): MediaTrackConstraints {
  return {
    frameRate: { ideal: settings.frameRate, max: settings.frameRate },
    ...(settings.resolution === "source" ? {} : { height: { ideal: settings.resolution, max: settings.resolution } }),
  };
}

type ScopedAudioConstraints = MediaTrackConstraints & { restrictOwnAudio: boolean };
type ScopedDisplayMediaOptions = DisplayMediaStreamOptions & { audio: ScopedAudioConstraints; systemAudio: "include"; windowAudio: "window" };

// restrictOwnAudio keeps the room's own playback out of a monitor share, so viewers do not hear
// themselves back. The voice filters would damage music and game sound.
const captureAudioConstraints: ScopedAudioConstraints = {
  restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
};

export function displayCaptureOptions(settings: StreamSettings): ScopedDisplayMediaOptions {
  return {
    video: { ...captureConstraintsForSettings(settings), displaySurface: "window" },
    audio: captureAudioConstraints,
    systemAudio: "include",
    windowAudio: "window",
  };
}

// Chrome/Edge 141+ scope window audio to the selected window when windowAudio
// is "window"; browsers that ignore the hint return no audio track at all, so
// there is nothing system-wide left to strip. Keep this as a safety net only
// for surfaces the browser reports outside the known set.
export function removeUnscopedWindowAudio(stream: MediaStream): boolean {
  const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
  if (surface === "browser" || surface === "monitor" || surface === "window") return false;
  for (const track of stream.getAudioTracks()) {
    track.stop();
    stream.removeTrack(track);
  }
  return true;
}

export function encodingForSettings(settings: StreamSettings, sourceHeight?: number): RTCRtpEncodingParameters {
  const targetHeight = settings.resolution === "source" ? Infinity : settings.resolution;
  return {
    maxBitrate: bitrateLimits[settings.resolution][settings.frameRate],
    maxFramerate: settings.frameRate,
    scaleResolutionDownBy: sourceHeight ? Math.max(1, sourceHeight / targetHeight) : 1,
  };
}

// Polling and manual changes share a sender. Read transactionId only when the
// previous update completes, so overlapping setParameters cannot invalidate it.
const senderUpdates = new WeakMap<RTCRtpSender, Promise<boolean>>();

export function applyScreenSettings(sender: RTCRtpSender, settings: StreamSettings, bitrateBudget?: number): Promise<boolean> {
  const next = (senderUpdates.get(sender) ?? Promise.resolve(true))
    .then(() => updateScreenSettings(sender, settings, bitrateBudget));
  senderUpdates.set(sender, next);
  return next;
}

async function updateScreenSettings(sender: RTCRtpSender, settings: StreamSettings, bitrateBudget?: number): Promise<boolean> {
  try {
    const parameters = sender.getParameters();
    if (!parameters.encodings?.length) parameters.encodings = [{}];
    const encoding = encodingForSettings(settings, sender.track?.getSettings().height);
    if (bitrateBudget !== undefined) encoding.maxBitrate = Math.min(encoding.maxBitrate!, Math.max(100_000, bitrateBudget));
    const preference: RTCDegradationPreference = settings.mode === "smooth" ? "maintain-framerate" : settings.mode === "detail" ? "maintain-resolution" : "balanced";
    const current = parameters.encodings[0];
    // Polling runs every two seconds; do not reconfigure the encoder when nothing changed.
    if (parameters.degradationPreference === preference && current.maxBitrate === encoding.maxBitrate
      && current.maxFramerate === encoding.maxFramerate && current.scaleResolutionDownBy === encoding.scaleResolutionDownBy) return true;
    Object.assign(current, encoding);
    parameters.degradationPreference = preference;
    await sender.setParameters(parameters);
    return true;
  } catch {
    return false;
  }
}
