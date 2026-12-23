import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import featureLedger from "./index.ts";
import { createFakeApi } from "./test-harness.ts";

// A config can name a tool the extension no longer registers, and a settings-tree test that
// skips when its environment is absent would never notice. This guard reads the example config
// directly and needs no permission state, so it always runs.
const exampleConfig = resolve(dirname(fileURLToPath(import.meta.url)), "../../configs/permissions.example.src.jsonc");

test("every ledger tool named in the example config is registered", async () => {
  const text = await readFile(exampleConfig, "utf8");
  const names = [...new Set(text.match(/ledger_[a-z_]+/g) ?? [])].sort();
  assert.ok(names.length > 0, `no ledger tool names found in ${exampleConfig}`);

  const api = createFakeApi();
  featureLedger(api);

  for (const name of names) {
    assert.ok(api.tools[name], `${name} is named in ${exampleConfig} but feature-ledger does not register it`);
  }
});
