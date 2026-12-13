import { chromium, type Page } from "playwright-core";
import { checksumState, readGameManifest, type GameCheckpoint, type OrderedGameAction } from "@playsay/game-sync";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

export const validatorVersion = "hs-sync-1";
const bundle = new URL(import.meta.url.includes("/src/") ? "../../game-sync-sdk/dist/game-sync.iife.js" : "./game-sync.iife.js", import.meta.url);
export async function sdkSource() {
  return (await readFile(bundle, "utf8")).split("//# sourceMappingURL=")[0];
}
const bridge = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">
<script>
const hsListeners=new Set();
window.__PLAY_SAY_GAME_SYNC_TRANSPORT__={
 subscribe(fn){hsListeners.add(fn);return ()=>hsListeners.delete(fn)},
 send(m){parent.postMessage({out:m},'*')}
};
window.addEventListener('message',e=>{if(e.source===parent) hsListeners.forEach(fn=>fn(e.data))});
window.addEventListener('securitypolicyviolation',()=>parent.postMessage({out:{kind:'blocked'}},'*'));
</script>`;

type Probe = { actor: number; click: string; observe: string; attribute?: string };
type Packet = { kind: string; event?: string; action?: OrderedGameAction; checkpoint?: GameCheckpoint<unknown>; manifest?: unknown };
type Lab = { packets: Packet[] };
function validSelector(value: unknown): value is string {
  return typeof value === "string" && /^[.#a-zA-Z0-9_ ='"\[\]-]{1,120}$/.test(value);
}
async function send(page: Page, message: object) {
  await page.evaluate(m => document.querySelector("iframe")!.contentWindow!.postMessage(m, "*"), message);
}
async function receive(page: Page, kind: string): Promise<Packet> {
  const found = await page.waitForFunction(k => {
    const queue = (window as unknown as Lab).packets;
    const index = queue.findIndex(m => m.kind === k);
    if (index >= 0) return queue.splice(index, 1)[0];
    return null;
  }, kind, { timeout: 2900 });
  return await found.jsonValue() as Packet;
}

let active = false;
export async function verifyMcpGame(html: string, probes: Probe[]) {
  const manifest = readGameManifest(html);
  if (!manifest || manifest.capabilities?.join() !== "actions" || Buffer.byteLength(html) > 1_000_000 ||
    !Array.isArray(probes) || probes.length !== 2 ||
    probes.some((p,i) => p.actor !== i || !validSelector(p.click) || !validSelector(p.observe) ||
      (p.attribute !== undefined && !/^data-[a-z-]{1,36}$/.test(p.attribute)))) throw Error("MCP_PROBE_INVALID");
  if (active) throw Error("MCP_BUSY");
  active = true;
  try {
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || "/usr/bin/chromium",
      env: { LANG: "en_US.UTF-8", HOME: "/tmp", TMPDIR: "/tmp", PATH: "/usr/bin:/bin" },
      args: ["--disable-background-networking", "--disable-extensions", "--disable-sync"],
      timeout: 6500,
    });
    const timer = setTimeout(() => { void browser.close(); }, 23000);
    try {
      let blocked = false;
      const pages = await Promise.all([0,1].map(async () => {
        const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false, viewport: { width: 900, height: 680 } });
        await context.route("**/*", route => { blocked = true; return route.abort(); });
        await context.routeWebSocket("**/*", ws => { blocked = true; void ws.close(); });
        const page = await context.newPage();
        context.on("page", child => { blocked = true; void child.close(); });
        page.on("pageerror", () => { blocked = true; });
        page.setDefaultTimeout(2800);
        return page;
      }));
      const start = async (actor: number, checkpoint?: GameCheckpoint<unknown>) => {
        const page = pages[actor];
        await page.goto("about:blank");
        await page.setContent('<iframe sandbox="allow-scripts" style="width:880px;height:650px"></iframe>');
        await page.evaluate(source => {
          const frame = document.querySelector("iframe")!;
          const q: Packet[] = (window as unknown as Lab).packets = [];
          window.addEventListener("message", e => {
            if (e.source === frame.contentWindow && e.data?.out && q.length < 100) q.push(e.data.out);
          });
          frame.srcdoc = source;
        }, html.replace(/<head(?:\s[^>]*)?>/i, head => head + bridge));
        const hello = (await receive(page, "hello")).manifest as Record<string, unknown> | undefined;
        if (!hello || Object.entries(manifest).some(([k,v])=>JSON.stringify(hello[k])!==JSON.stringify(v))) throw Error("MCP_HELLO");
        await send(page,{kind:"context",actorId:"player-"+actor,isAuthority:actor===0,runId:"mcp-run",seed:321,checkpoint});
        if ((await receive(page,"lifecycle")).event !== "ready") throw Error("MCP_NOT_READY");
      };
      await Promise.all([start(0),start(1)]);
      const cover = await pages[0].screenshot({ type: "jpeg", quality: 68 }).catch(() => undefined);
      const observe = async (p: Probe) => Promise.all(pages.map(async page => {
        const node=page.frameLocator("iframe").locator("css="+p.observe).first();
        await node.waitFor({state:"visible"});
        return p.attribute ? node.getAttribute(p.attribute) : node.innerText();
      }));
      const check = (v: (string|null)[]) => {
        if (v[0] == null || v[0] !== v[1] || v[0].length>4096) throw Error("MCP_STATE_MISMATCH");
      };
      const settle = () => Promise.all(pages.map(p => p.evaluate(()=>new Promise<void>(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok()))))));
      let previous: GameCheckpoint<unknown> | undefined;
      for (const [index,p] of probes.entries()) {
        const before = await observe(p);
        await new Promise(resolve=>setTimeout(resolve,2100));
        await pages[index].frameLocator("iframe").locator("css="+p.click).first().click();
        const {action} = await receive(pages[index],"action-request");
        if (!action || action.actorId!=="player-"+index || action.runId!=="mcp-run" || !action.eventId ||
            action.gameId!==manifest.gameId || action.stateVersion!==manifest.stateVersion ||
            Buffer.byteLength(JSON.stringify(action))>16384) throw Error("MCP_ACTION_INVALID");
        const ordered = {kind:"ordered-action",action:{...action,authorityRevision:index+1,logicalTime:index+1}};
        await Promise.all(pages.map(page=>send(page,ordered)));
        await settle();
        const after = await observe(p);
        check(after);
        if (before.some((value,j)=>value===after[j])) throw Error("MCP_NO_CHANGE");
        await Promise.all(pages.map(page=>send(page,ordered)));
        await settle();
        if (JSON.stringify(await observe(p))!==JSON.stringify(after)) throw Error("MCP_DUPLICATE");
        if (!index) {
          await start(1);
          await send(pages[1],ordered);
          await settle();
          check(await observe(p));
        }
        const {checkpoint: cp} = await receive(pages[0],"checkpoint");
        if (!cp || cp.revision!==index+1 || cp.checksum!==checksumState(cp.state) || cp.gameId!==manifest.gameId ||
            cp.runId!=="mcp-run" || cp.seed!==321 || cp.stateVersion!==manifest.stateVersion ||
            Buffer.byteLength(JSON.stringify(cp))>524288) throw Error("MCP_CHECKPOINT");
        await start(1,cp);
        if (previous) await send(pages[1],{kind:"checkpoint",checkpoint:previous});
        await settle();
        if (JSON.stringify(await observe(p))!==JSON.stringify(after)) throw Error("MCP_RESTORE");
        previous=cp;
        for(const page of pages) if(await page.evaluate(()=>(window as unknown as Lab).packets.some(m=>m.kind==="blocked"))) blocked=true;
        if(blocked) throw Error("MCP_ISOLATION");
      }
      return { sha256:createHash("sha256").update(html).digest("hex"), validatorVersion, cover:cover?.toString("base64") };
    } finally { clearTimeout(timer); await browser.close(); }
  } finally { active=false; }
}
