import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { adminReplies } from "../ui/src/admin-replies.ts";
import { labReplies } from "../ui/src/lab-replies.ts";

test("every registered Custom UI resolver action has an invoke decoder", async () => {
  type Define = (name: string, handler: unknown) => unknown;
  const require = createRequire(import.meta.url);
  const { default: Resolver }: { default: { prototype: { define: Define } } } =
    require("@forge/resolver");
  const { define } = Resolver.prototype;
  const registrations = new Map<unknown, string[]>();
  Resolver.prototype.define = function (name, handler) {
    const names = registrations.get(this) ?? [];
    names.push(name);
    registrations.set(this, names);
    return define.call(this, name, handler);
  };
  try {
    await import("../src/index.ts");
  } finally {
    Resolver.prototype.define = define;
  }
  const contracts = [adminReplies, labReplies];
  assert.equal(registrations.size, contracts.length);
  for (const [index, names] of [...registrations.values()].entries()) {
    const contract = contracts[index];
    assert.deepEqual(Object.keys(contract).sort(), names.sort());
    for (const decoder of Object.values(contract)) assert.equal(typeof decoder, "function");
  }
});
