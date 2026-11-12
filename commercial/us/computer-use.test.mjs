import assert from "node:assert/strict";
import test from "node:test";
import { newKeyPair, privateKey, publicKey, signPass } from "../pass.mjs";
import { computerUseAction, computerUseRequest } from "./computer-use.mjs";
import { handleComputerUse } from "./server.mjs";

const shenzhen = newKeyPair();
const szPrivate = privateKey(shenzhen.privateKey);
const passKey = publicKey(shenzhen.publicKey);
const env = { OPENAI_API_KEY: "sk-test", OPENAI_MODEL: "fixed-model" };
const image = "abcd";

test("a screen request carries the picture and does not name a stored transcript", () => {
  const request = computerUseRequest(env, { instruction: "press the button", image, width: 10, height: 20 });
  assert.equal(request.store, false);
  assert.equal(request.model, "fixed-model");
  assert.equal(request.input[0].content[1].image_url, `data:image/jpeg;base64,${image}`);
  assert.equal(computerUseRequest(env, { instruction: "look", image: "a,b" }), null);
});

test("the reply is only the action", () => {
  const action = computerUseAction({ output: [{ content: [{ type: "output_text", text: "{\"type\":\"click\",\"x\":1,\"y\":2,\"password\":false}" }] }] });
  assert.deepEqual(action, { type: "click", x: 1, y: 2, password: false });
});

test("one helper pass buys one decision and the picture is not returned", async () => {
  const pass = signPass(szPrivate, { uid: "user-1", tid: "task-1", kind: "helper" });
  const reports = [];
  const result = await handleComputerUse(`Bearer ${pass}`, { instruction: "press the button", image }, {
    passKey,
    env,
    upstream: async () => ({
      ok: true,
      json: async () => ({ output: [{ content: [{ type: "output_text", text: "{\"type\":\"done\",\"summary\":\"pressed\",\"password\":false}" }] }] }),
    }),
    report: async (row) => { reports.push(row); },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { action: { type: "done", summary: "pressed", password: false } });
  assert.equal(JSON.stringify(result.body).includes(image), false);
  assert.equal(JSON.stringify(result.body).includes("fixed-model"), false);
  assert.equal(reports[0].ok, true);
  assert.equal((await handleComputerUse(`Bearer ${pass}`, { instruction: "again", image }, {
    passKey, env, upstream: async () => { throw new Error("spent"); }, report: async () => {},
  })).status, 409);
});

test("a video pass cannot buy a screen decision", async () => {
  const pass = signPass(szPrivate, { uid: "user-1", tid: "task-v", kind: "video" });
  let called = false;
  const result = await handleComputerUse(`Bearer ${pass}`, { instruction: "look", image }, {
    passKey, env, upstream: async () => { called = true; return { ok: false }; }, report: async () => {},
  });
  assert.equal(result.status, 401);
  assert.equal(called, false);
});
