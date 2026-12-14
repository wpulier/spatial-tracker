// Record the real gallery on a repeatable clock. No webcam, credentials or recordings.
import { chromium } from "playwright";
import { preview } from "vite";
import { mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";

const base = "/spatial-tracker/";
const server = await preview({ root: "gallery", base, preview: { host: "127.0.0.1", port: 0 } });
const dir = "output/playwright";
await mkdir(dir, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    permissions: ["clipboard-write"],
  });
  const start = new Date("2026-01-01T12:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(+start + 1000));
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  // Exercise the Pages path without making requests to the public site.
  await page.route("https://wpulier.github.io/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const response = await page.request.get(origin + path);
    await route.fulfill({ response });
  });
  await page.goto("https://wpulier.github.io" + base);
  const ffmpeg = spawn(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-y",
      "-f",
      "image2pipe",
      "-framerate",
      "20",
      "-vcodec",
      "mjpeg",
      "-i",
      "pipe:0",
      "-c:v",
      "libx264",
      "-crf",
      "17",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      dir + "/spatial-tracker.mp4",
    ],
    { stdio: ["pipe", "ignore", "inherit"] },
  );
  const done = once(ffmpeg, "close");
  try {
    for (let i = 0; i < 300; i++) {
      if (i === 50) await page.fill("#rule", "hands.pinch > 0.95 && abs(face.yaw) < 18");
      if (i === 77 || i === 160) {
        if (i === 160) await page.fill("#rule", "hands.pinch > 0.7 && abs(face.yaw) < 18");
        await page.locator("#run-cases").evaluate((b) => b.click());
        await page.locator("#test-lab").evaluate((el) => el.scrollIntoView());
      }
      if (i === 119 || i === 205) await page.evaluate(() => window.scrollTo(0, 0));
      if (i === 233) await page.locator("#experiment-share").evaluate((b) => b.click());
      if (i === 267) await page.locator("#experiment-submit").evaluate((b) => b.click());
      await page.clock.runFor(50);
      if (i === 12) await page.screenshot({ path: dir + "/poster.png" });
      const frame = await page.screenshot({ type: "jpeg", quality: 94 });
      if (!ffmpeg.stdin.write(frame)) await once(ffmpeg.stdin, "drain");
    }
  } finally {
    ffmpeg.stdin.end();
    const [status] = await done;
    if (status !== 0) throw new Error("Video encoding failed");
  }
  console.log(dir + "/spatial-tracker.mp4");
} finally {
  await browser.close();
  server.httpServer.close();
}
