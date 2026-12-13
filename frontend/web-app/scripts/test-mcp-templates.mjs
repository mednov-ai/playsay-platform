// Run from the repository after building game-sync-sdk and game-adapter-service.
// This smoke test executes only the two reviewed source fixtures. Never pass user HTML to JSDOM.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { checksumState, readGameManifest } from "@playsay/game-sync";
import { optimizeEmbeddedImages } from "../../game-adapter-service/dist/image-optimizer.js";

const fixtures = new URL("../../../backend/api-gateway/mcp-server/src/main/resources/mcp/", import.meta.url);

function player(html, index, checkpoint) {
  let receive;
  const messages = [];
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    beforeParse(window) {
      window.HTMLElement.prototype.scrollIntoView = () => {};
      window.HTMLCanvasElement.prototype.getContext = () => null;
      window.matchMedia = () => ({ matches: false, addEventListener() {} });
      window.ResizeObserver = class { observe() {} };
      window.__PLAY_SAY_GAME_SYNC_TRANSPORT__ = {
        send(message) { messages.push(structuredClone(message)); },
        subscribe(callback) { receive = callback; return () => {}; },
      };
    },
  });
  assert.deepEqual(messages[0].manifest, readGameManifest(html));
  receive({ kind: "context", actorId: "player-" + index, runId: "test", seed: 321, isAuthority: index === 0, checkpoint });
  assert.equal(messages[1].event, "ready");
  return {
    receive,
    find: selector => dom.window.document.querySelector(selector),
    last: kind => messages.findLast(message => message.kind === kind),
    close: () => dom.window.close(),
  };
}

for (const name of ["market-day", "magic-flashlight"]) {
  test(name, async () => {
    const input = await readFile(new URL(name + ".html", fixtures), "utf8");
    const { html } = await optimizeEmbeddedImages(input);
    assert.ok(Buffer.byteLength(html) <= 1_000_000);
    const peers = [player(html, 0), player(html, 1)];
    const market = name === "market-day";
    let previous;
    try {
      for (const index of [0, 1]) {
        const click = market ? "#actions button" : index ? "#freeze" : "#actionArea button";
        const observe = market ? "#phaseTag" : index ? "#stage" : "#missionTitle";
        const values = () => peers.map(peer => !market && index
          ? peer.find(observe).getAttribute("data-frozen") : peer.find(observe).textContent);
        const before = values();
        peers[index].find(click).click();
        const { action } = peers[index].last("action-request");
        assert.equal(action.actorId, "player-" + index);
        const ordered = { kind: "ordered-action", action: { ...action, authorityRevision: index + 1, logicalTime: index + 1 } };
        peers.forEach(peer => peer.receive(ordered));
        const after = values();
        assert.equal(after[0], after[1]);
        assert.notEqual(after[0], before[0]);
        peers.forEach(peer => peer.receive(ordered));
        assert.deepEqual(values(), after);
        if (!index) {
          peers[1].close();
          peers[1] = player(html, 1);
          peers[1].receive(ordered);
          assert.deepEqual(values(), after);
        }
        const { checkpoint } = peers[0].last("checkpoint");
        assert.equal(checkpoint.revision, index + 1);
        assert.equal(checkpoint.checksum, checksumState(checkpoint.state));
        peers[1].close();
        peers[1] = player(html, 1, checkpoint);
        if (previous) peers[1].receive({ kind: "checkpoint", checkpoint: previous });
        assert.deepEqual(values(), after);
        previous = checkpoint;
      }
    } finally { peers.forEach(peer => peer.close()); }
  });
}
