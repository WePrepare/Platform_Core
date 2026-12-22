/**
 * A service that is down says so in words (src/lib/detail.ts, used by ApiError in src/lib/api.ts), pinned.
 *
 *   npm test        (Node 22+ runs TypeScript directly)
 */
import assert from "node:assert/strict";

import { SERVICE_DID_NOT_ANSWER, plainServerFault } from "../src/lib/detail.ts";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test("a stock reason phrase on a 5xx becomes a plain sentence", () => {
  for (const phrase of ["Internal Server Error", "bad gateway", " Service Unavailable ", "Gateway Timeout", ""]) {
    assert.equal(plainServerFault(500, phrase), SERVICE_DID_NOT_ANSWER, phrase);
  }
  assert.equal(plainServerFault(503, "Service Unavailable"), SERVICE_DID_NOT_ANSWER);
});

test("a server fault that says something of its own is left alone", () => {
  assert.equal(plainServerFault(500, "The coding service did not answer."), null);
  assert.equal(plainServerFault(502, "M04 refused the call"), null);
});

test("a refusal below 500 is never rewritten, even with a stock phrase", () => {
  assert.equal(plainServerFault(404, "Not Found"), null);
  assert.equal(plainServerFault(422, "Internal Server Error"), null);
});

console.log(`${passed} server-fault tests passed`);
