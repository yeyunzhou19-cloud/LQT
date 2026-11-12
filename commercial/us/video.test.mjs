import assert from "node:assert/strict";
import test from "node:test";
import { submitVideo, videoSubmitUrl } from "./video.mjs";

test("POST /v1 is not called", async () => {
  let called = false;
  const result = await submitVideo({ job: "clip" }, { LINGQITU_LK666_URL: "https://lk666.example/v1" }, async () => {
    called = true;
    return { ok: true, json: async () => ({}) };
  });
  assert.equal(result, null);
  assert.equal(called, false);
  assert.equal(videoSubmitUrl({ LINGQITU_LK666_URL: "https://lk666.example/v1" }).problem, "LINGQITU_LK666_URL");
});

test("a /v1/ resource is the POST target", async () => {
  let seen = "";
  const result = await submitVideo({ job: "clip" }, {
    LINGQITU_LK666_URL: "https://lk666.example/v1/videos",
    LINGQITU_LK666_KEY: "k",
  }, async (url) => {
    seen = String(url);
    return { ok: true, json: async () => ({ id: "job1", status: "pending" }) };
  });
  assert.equal(seen, "https://lk666.example/v1/videos");
  assert.equal(result.upstream, "job1");
});

test("LINGQITU_LK666_SUBMIT_PATH replaces the path only when it names a resource", () => {
  const target = videoSubmitUrl({ LINGQITU_LK666_URL: "https://lk666.example/v1", LINGQITU_LK666_SUBMIT_PATH: "/v1/media" });
  assert.equal(target.url, "https://lk666.example/v1/media");
  assert.equal(videoSubmitUrl({ LINGQITU_LK666_URL: "https://lk666.example/v1/videos", LINGQITU_LK666_SUBMIT_PATH: "/v1" }).problem, "LINGQITU_LK666_SUBMIT_PATH");
});
