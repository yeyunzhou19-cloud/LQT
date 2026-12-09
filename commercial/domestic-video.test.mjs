import assert from "node:assert/strict";
import test from "node:test";
import { createDomesticMedia, createMockMedia, domesticVideoUrl, videoJobText } from "./domestic-video.mjs";

test("a video URL is one domestic resource, and a US or OpenAI host is not called", async () => {
  assert.equal(domesticVideoUrl({}).problem, "unconfigured");
  assert.equal(domesticVideoUrl({ LINGQITU_MEDIA_URL: "https://api.lk888.ai/v1/videos" }).url, "https://api.lk888.ai/v1/videos");
  assert.equal(domesticVideoUrl({ LINGQITU_MEDIA_URL: "https://api.lk666.ai/v1/videos" }).url, "https://api.lk666.ai/v1/videos");
  assert.equal(domesticVideoUrl({ LINGQITU_MEDIA_URL: "http://127.0.0.1:9/v1/videos" }).url, "http://127.0.0.1:9/v1/videos");
  assert.equal(domesticVideoUrl({ LINGQITU_MEDIA_URL: "https://us.vgyryo.com/v1/videos" }).problem, "forbidden");
  assert.equal(domesticVideoUrl({ LINGQITU_MEDIA_URL: "https://api.openai.com/v1/videos" }).problem, "forbidden");
  assert.equal(domesticVideoUrl({ LINGQITU_MEDIA_URL: "https://api.lk888.ai/v1" }).problem, "LINGQITU_MEDIA_URL");
  assert.equal(videoJobText("  一段产品视频  ").job, "一段产品视频");
  assert.equal(videoJobText("").problem, "job");
  assert.equal(videoJobText("x".repeat(4001)).problem, "length");

  const calls = [];
  const forbidden = createDomesticMedia({ LINGQITU_MEDIA_URL: "https://us.vgyryo.com/api/video" }, async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ id: "nope", status: "done", result: "nope" }) };
  });
  const openai = createDomesticMedia({ LINGQITU_MEDIA_URL: "https://api.openai.com/v1/videos" }, async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ id: "nope", status: "done", result: "nope" }) };
  });
  assert.equal(forbidden.configured, false);
  assert.equal(openai.configured, false);
  assert.equal(await forbidden.submit("clip"), null);
  assert.equal(await openai.submit("clip"), null);
  assert.deepEqual(calls, []);

  const down = createDomesticMedia({
    LINGQITU_MEDIA_URL: "http://127.0.0.1:9/v1/videos",
    LINGQITU_LK666_KEY: "fixture-media-key",
  }, async (url) => {
    calls.push(String(url));
    return { ok: false, status: 302, headers: { get: () => "https://us.vgyryo.com/api/video" }, json: async () => ({}) };
  });
  assert.equal(down.configured, true);
  assert.equal(await down.submit("clip"), null);
  assert.deepEqual(calls, ["http://127.0.0.1:9/v1/videos"]);

  let seen = null;
  const local = createDomesticMedia({
    LINGQITU_MEDIA_URL: "https://api.lk888.ai/v1/videos",
    LINGQITU_LK666_KEY: "fixture-media-key",
  }, async (url, init) => {
    seen = { url: String(url), authorization: init.headers.authorization, body: JSON.parse(init.body) };
    return { ok: true, json: async () => ({ id: "job-1", status: "done", result: "see fixture-media-key" }) };
  });
  const opened = await local.submit("clip");
  assert.equal(seen.url, "https://api.lk888.ai/v1/videos");
  assert.equal(seen.authorization, "Bearer fixture-media-key");
  assert.deepEqual(seen.body, { job: "clip" });
  assert.equal(opened.result, "see [redacted]");
  assert.equal(JSON.stringify(opened).includes("fixture-media-key"), false);
  assert.equal(calls.length, 1);
});

test("the mock media keeps no prompt and does not open a socket", async () => {
  const media = createMockMedia();
  const opened = await media.submit("不要留下这段说明");
  assert.equal(opened.status, "pending");
  assert.equal(JSON.stringify([...media.jobs.values()]).includes("不要留下"), false);
  assert.equal((await media.fetch(opened.id)).status, "pending");
  assert.equal(media.complete(opened.id, "ready"), true);
  assert.equal((await media.fetch(opened.id)).result, "ready");
  assert.equal(await media.cancel(opened.id), false);
});
