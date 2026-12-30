/**
 * Measures one sender feeding 1-4 local viewers with the app's real quality and adaptation code.
 * Usage: npm run bench:viewers -- [resolution=1080] [fps=60] [mode=smooth] [codec=auto]
 * BENCH_CHANNEL=msedge|chrome uses an installed browser instead of Playwright's Chromium.
 * Viewers decode on this same machine and there is no real network, so CPU is an upper bound.
 */
import { createServer } from "node:http";
import { cpus } from "node:os";
import type { AddressInfo } from "node:net";
import { chromium } from "@playwright/test";
import { build } from "esbuild";

const MAX_VIEWERS = 4;
const SAMPLES = 6;
const WARMUP_SAMPLES = 2;
const [resolution = "1080", frameRate = "60", mode = "smooth", codec = "auto"] = process.argv.slice(2);

const busyTime = () => cpus().reduce((sum, { times }) => ({ idle: sum.idle + times.idle, total: sum.total + Object.values(times).reduce((a, b) => a + b, 0) }), { idle: 0, total: 0 });

const bundle = await build({
  stdin: { contents: 'export * from "./scripts/bench-session";', resolveDir: process.cwd(), loader: "ts" },
  bundle: true, write: false, format: "iife", globalName: "bench",
});
const server = createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end("<body></body>"); });
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ channel: process.env.BENCH_CHANNEL });
try {
  console.log(`${cpus()[0].model.trim()} · browser ${browser.version()} · ${resolution}p${frameRate} ${mode} ${codec}`);
  for (let viewers = 1; viewers <= MAX_VIEWERS; viewers++) {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const before = busyTime();
    const result = await page.evaluate(`bench.runSession(${JSON.stringify({ viewers, samples: SAMPLES, warmup: WARMUP_SAMPLES,
      settings: { mode, resolution: resolution === "source" ? "source" : Number(resolution), frameRate: Number(frameRate), codec } })})`) as Record<string, unknown>;
    const after = busyTime();
    const cpuPercent = Math.round(100 * (1 - (after.idle - before.idle) / (after.total - before.total)));
    console.log(JSON.stringify({ viewers, ...result, cpuPercent }));
    await page.close();
  }
} finally { await browser.close(); server.close(); }
