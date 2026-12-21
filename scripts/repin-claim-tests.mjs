#!/usr/bin/env node
// Re-pin the normalized key-claim test bodies after a deliberate test edit.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectKeyTestPins } from "./check-claims.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(repositoryRoot, "scripts", "claim-test-pins.json");
const pins = collectKeyTestPins();
writeFileSync(target, `${JSON.stringify(pins, null, 2)}\n`);
console.log(`repin-claim-tests: pinned ${Object.keys(pins).length} key-claim test bodies in scripts/claim-test-pins.json`);
