import assert from "node:assert/strict";
import test from "node:test";
import { autkaVerdict, feedVerdict, parseStatusArgs, parseIndexHeader, inspectCatalog, PROJECTS } from "../src/status-logic.ts";

test("feeds degrades when registry or inventory cannot be checked", () => {
  assert.equal(feedVerdict({ pipelineOk: true, registryAvailable: false, inventoryAvailable: false, missing: 0, tiny: 0 }), "degraded");
  assert.equal(feedVerdict({ pipelineOk: true, registryAvailable: true, inventoryAvailable: false, missing: 0, tiny: 0 }), "degraded");
});

test("feeds keeps existing pipeline and content failure semantics", () => {
  assert.equal(feedVerdict({ pipelineOk: false, registryAvailable: true, inventoryAvailable: true, missing: 0, tiny: 0 }), "down");
  assert.equal(feedVerdict({ pipelineOk: true, registryAvailable: true, inventoryAvailable: true, missing: 1, tiny: 0 }), "degraded");
  assert.equal(feedVerdict({ pipelineOk: true, registryAvailable: true, inventoryAvailable: true, missing: 0, tiny: 0 }), "ok");
});

test("autka degrades when feature endpoints are unavailable", () => {
  assert.equal(autkaVerdict({ healthy: true, offersAvailable: false, sourcesAvailable: false, offers: null }), "degraded");
  assert.equal(autkaVerdict({ healthy: true, offersAvailable: true, sourcesAvailable: false, offers: 42 }), "degraded");
});

test("autka distinguishes backend failure, empty offers and healthy service", () => {
  assert.equal(autkaVerdict({ healthy: false, offersAvailable: false, sourcesAvailable: false, offers: null }), "down");
  assert.equal(autkaVerdict({ healthy: true, offersAvailable: true, sourcesAvailable: true, offers: 0 }), "degraded");
  assert.equal(autkaVerdict({ healthy: true, offersAvailable: true, sourcesAvailable: true, offers: 42 }), "ok");
});

test("status scopes and detail flags are validated", () => {
  assert.deepEqual(parseStatusArgs(), { deep: false, detail: false });
  assert.deepEqual(PROJECTS, ["tvpi", "feeds", "weather", "autka", "kanarek"]);
  assert.equal(parseStatusArgs({deep:true}).deep,true);
  for (const project of PROJECTS) assert.equal(parseStatusArgs({project}).project, project);
  assert.equal(parseStatusArgs({project:"kanarek", detail:true}).detail, true);
  for (const bad of [null, [], 2, {project:"unknown"}, {project:null}, {deep:"true"}, {detail:1}, {extra:true}]) assert.equal(parseStatusArgs(bad), null);
});

test("index freshness reads only the bounded metadata prefix", () => {
  const prefix = '{"version":4,"generated_at":"2026-12-06T00:00:00Z","item_count":12,"items":[{"text":"partial';
  assert.deepEqual(parseIndexHeader(prefix), {generated_at:"2026-12-06T00:00:00Z", item_count:12});
  for (const bad of ["", '{"generated_at":"bad","item_count":0,"items":[', '{"generated_at":"2026-12-06T00:00:00Z","item_count":-1,"items":[']) assert.equal(parseIndexHeader(bad), null);
  const input = {pipelineOk:true, registryAvailable:true, inventoryAvailable:true, missing:0, tiny:0};
  assert.equal(feedVerdict({...input, indexFresh:false}), "degraded");
  assert.equal(feedVerdict({...input, pipelineOk:false, pipelineKnown:false}), "degraded");
});

test("catalog rejects bad counts, duplicate keys and invalid rows", () => {
  const valid = {feed_count:2, feeds:[{key:"one", entry_count:1},{key:"two",entry_count:0}]};
  assert.deepEqual(inspectCatalog(valid), {count:2,present:2,empty:["two"],mismatch:0});
  assert.equal(inspectCatalog({...valid, feed_count:3}).mismatch,1);
  for (const catalog of [null, {feed_count:-1, feeds:[]}, {feed_count:2,feeds:[valid.feeds[0],valid.feeds[0]]},
    {feed_count:1,feeds:[{key:"one",entry_count:-2}]}, {feed_count:1,feeds:[null]}, {feed_count:1,feeds:[{key:"one",entry_count:"1"}]}]) {
    assert.equal(inspectCatalog(catalog),null);
  }
});
