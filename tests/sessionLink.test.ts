import assert from "node:assert/strict";
import { demoLink } from "../src/lib/sessionLink.ts";

for (const query of ["?as=admin", "?as=student&candidate=seed", "?candidate=other"]) {
  assert.deepEqual(demoLink(query, false), { asRole: null, candidate: null });
}
assert.deepEqual(demoLink("?as=student&candidate=seed", true), { asRole: "student", candidate: "seed" });
assert.deepEqual(demoLink("?as=admin", true), { asRole: "admin", candidate: null });
