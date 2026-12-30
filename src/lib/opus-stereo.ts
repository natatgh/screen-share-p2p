const STEREO_PARAMETERS = "stereo=1;sprop-stereo=1;maxaveragebitrate=128000";

/**
 * Opus is negotiated as ~32 kb/s mono unless the receiver asks for more, and no WebRTC API
 * exposes that request, so the viewer adds it to its own answer.
 */
export function requestStereoAudio(sdp: string): string {
  const payload = sdp.match(/^a=rtpmap:(\d+) opus\/48000\/2\r?$/im)?.[1];
  if (!payload) return sdp;
  return sdp.replace(new RegExp(`^(a=fmtp:${payload} )([^\\r\\n]*)`, "m"), (line, prefix: string, parameters: string) =>
    /(^|;)\s*stereo=/.test(parameters) ? line : `${prefix}${parameters};${STEREO_PARAMETERS}`);
}
