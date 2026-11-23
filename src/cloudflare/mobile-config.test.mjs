import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("mobile Worker template is separate, unpublished, and without credentials", async () => {
  const mobile = JSON.parse(await readFile(new URL("../../config/wrangler-mobile.example.json", import.meta.url), "utf8"));
  const existing = JSON.parse(await readFile(new URL("../../config/wrangler.json", import.meta.url), "utf8"));
  assert.notEqual(mobile.name, existing.name);
  assert.equal(mobile.main, "../src/cloudflare/mobile-chat-worker.mjs");
  assert.equal(mobile.workers_dev, false);
  assert.equal(mobile.preview_urls, false);
  assert.ok(!mobile.vpc_services || mobile.vpc_services.length === 0);
  assert.deepEqual(mobile.vars, {});
  assert.doesNotMatch(JSON.stringify(mobile), /(?:SECRET|KEY|TOKEN|PASSWORD|AUD|EMAIL|VPC_SERVICE_ID)/);
});
