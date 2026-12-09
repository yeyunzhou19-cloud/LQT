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
  let authorization = "";
  const result = await submitVideo({ job: "clip" }, {
    LINGQITU_LK666_URL: "https://lk666.example/v1/videos",
    LINGQITU_LK666_KEY: "k",
  }, async (url, init) => {
    seen = String(url);
    authorization = init.headers.authorization;
    return { ok: true, json: async () => ({ id: "job1", status: "pending" }) };
  });
  assert.equal(seen, "https://lk666.example/v1/videos");
  assert.equal(authorization, "Bearer k");
  assert.equal(result.upstream, "job1");
});

test("LK666_API_KEY is the video bearer only when LINGQITU_LK666_KEY is empty", async () => {
  let authorization = "";
  await submitVideo("clip", {
    LINGQITU_LK666_URL: "https://lk666.example/v1/videos",
    LK666_API_KEY: "legacy-key",
  }, async (_url, init) => {
    authorization = init.headers.authorization;
    return { ok: true, json: async () => ({ id: "job1", status: "pending" }) };
  });
  assert.equal(authorization, "Bearer legacy-key");
  authorization = "";
  await submitVideo("clip", {
    LINGQITU_LK666_URL: "https://lk666.example/v1/videos",
    LINGQITU_LK666_KEY: "primary-key",
    LK666_API_KEY: "legacy-key",
  }, async (_url, init) => {
    authorization = init.headers.authorization;
    return { ok: false };
  });
  assert.equal(authorization, "Bearer primary-key");
});

test("LINGQITU_LK666_SUBMIT_PATH replaces the path only when it names a resource", () => {
  const target = videoSubmitUrl({ LINGQITU_LK666_URL: "https://lk666.example/v1", LINGQITU_LK666_SUBMIT_PATH: "/v1/media" });
  assert.equal(target.url, "https://lk666.example/v1/media");
  assert.equal(videoSubmitUrl({ LINGQITU_LK666_URL: "https://lk666.example/v1/videos", LINGQITU_LK666_SUBMIT_PATH: "/v1" }).problem, "LINGQITU_LK666_SUBMIT_PATH");
});
