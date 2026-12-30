import assert from "node:assert/strict";
import test from "node:test";
import { requestStereoAudio } from "../src/lib/opus-stereo";

const sdp = "m=audio 9 UDP/TLS/RTP/SAVPF 111 0\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\na=rtpmap:0 PCMU/8000\r\n";

test("asks for stereo on the Opus line only and keeps line endings", () => {
  const result = requestStereoAudio(sdp);
  assert.match(result, /a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=128000\r\na=rtpmap:0/);
  assert.equal(requestStereoAudio(result), result);
});

test("leaves descriptions without Opus untouched", () => {
  const video = "m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 VP8/90000\r\n";
  assert.equal(requestStereoAudio(video), video);
});
