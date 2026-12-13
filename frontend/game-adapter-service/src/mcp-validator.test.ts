import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { verifyMcpGame, sdkSource, validatorVersion } from "./mcp-validator.js";
import { optimizeEmbeddedImages } from "./image-optimizer.js";

const fixtures = new URL("../../../backend/api-gateway/mcp-server/src/main/resources/mcp/", import.meta.url);
const market = [0,1].map(actor => ({actor,click:"#actions button",observe:"#phaseTag"}));
const flash = [{actor:0,click:"#actionArea button",observe:"#missionTitle"},
  {actor:1,click:"#freeze",observe:"#stage",attribute:"data-frozen"}];
const html = (name:string) => readFile(new URL(name + ".html", fixtures),"utf8");

it("provides an inline game SDK and rejects untrusted probes before launch", async () => {
  expect(await sdkSource()).toContain("PlaySayGameSync");
  await expect(verifyMcpGame("<html></html>", market)).rejects.toThrow("MCP_PROBE_INVALID");
  await expect(verifyMcpGame(await html("market-day"), [market[0],market[0]])).rejects.toThrow("MCP_PROBE_INVALID");
});
describe.runIf(Boolean(process.env.CHROMIUM_EXECUTABLE_PATH))("MCP isolated browser acceptance", () => {
  for (const [name,probes] of [["market-day",market],["magic-flashlight",flash]] as const) {
    it(name,async () => {
      const result = await verifyMcpGame((await optimizeEmbeddedImages(await html(name))).html,probes);
      expect(result.validatorVersion).toEqual(validatorVersion);
      expect(result.cover?.length).toBeGreaterThan(1000);
      expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
    },35000);
  }
  it("fails games without handshake and with network dependencies",async () => {
    const source=await html("market-day");
    await expect(verifyMcpGame(source.replaceAll("__PLAY_SAY_GAME_SYNC_TRANSPORT__","__unavailable"),market)).rejects.toThrow();
    await expect(verifyMcpGame(source.replace("<body>",'<body><img src="https://invalid.example/">'),market)).rejects.toThrow();
  },70000);
});
