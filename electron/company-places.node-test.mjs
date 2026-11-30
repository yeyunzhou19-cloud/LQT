import assert from "node:assert/strict";
import test from "node:test";
import { ownServerAddAllowed } from "./company-places.mjs";

test("the packaged company desktop does not add a privately hosted server", () => {
  assert.equal(ownServerAddAllowed({ packaged: true, remoteClient: false }), false);
  assert.equal(ownServerAddAllowed({ packaged: false, remoteClient: false }), true, "an unpackaged dev build still can");
  assert.equal(ownServerAddAllowed({ packaged: false, remoteClient: true }), false, "a remote client never adds one");
  assert.equal(ownServerAddAllowed({ packaged: true, remoteClient: true }), false);
});
