import { useState } from "react";
import { Copy, Plug } from "lucide-react";
import { useAppTranslation } from "../../../shared/i18n";
import { Button } from "../../../components/ui/button";

const origins = new Map([
  ["https://dev.online.honey.school", "DEV"],
  ["https://dev.online.honeyschool.ru", "DEV"],
  ["https://online.honey.school", "PROD"],
  ["https://online.honeyschool.ru", "PROD"],
]);
const clients = {
  codex: { version: "0.166.0", docs: "https://developers.openai.com/codex/mcp/" },
  claude: { version: "2.1.159", docs: "https://code.claude.com/docs/en/mcp" },
  cursor: { version: "3.32.10", docs: "https://cursor.com/docs/context/mcp" },
  other: { version: "2025-06-18", docs: "https://modelcontextprotocol.io/specification/2025-06-18/basic/transports" },
};
type Client = keyof typeof clients;

export function setupFor(origin: string, client: Client) {
  const environment = origins.get(origin);
  if (!environment) return null;
  const url = origin + "/api/mcp";
  const name = "honeyschool_" + environment.toLowerCase();
  const variable = `HONEY_${environment}_${client.toUpperCase()}_TOKEN`;
  const header = "Bearer ${" + (client === "cursor" ? "env:" : "") + variable + "}";
  const headers = { Authorization: header };
  const snippets = {
    codex: `[mcp_servers.${name}]\nurl = "${url}"\nbearer_token_env_var = "${variable}"`,
    claude: `claude mcp add-json --scope user ${name} '${JSON.stringify({ type: "http", url, headers })}'`,
    cursor: JSON.stringify({ mcpServers: { [name]: { url, headers } } }, null, 2),
    other: `Streamable HTTP\nURL: ${url}\nAuthorization: Bearer <${variable}>`,
  };
  return { environment, url, variable, snippet: snippets[client] };
}

function CopyText({ value, label }: { value: string; label: string }) {
  const { t } = useAppTranslation();
  const [status, setStatus] = useState<"copied" | "manualCopy" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch { setStatus("manualCopy"); }
  }
  return <div className="grid min-w-0 gap-2">
    <pre tabIndex={0} aria-label={label} className="select-text whitespace-pre-wrap rounded-lg bg-slate-100 p-3 text-sm text-slate-900 [overflow-wrap:anywhere] focus-visible:outline-2">{value}</pre>
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" onClick={() => void copy()}>
        <Copy aria-hidden="true" className="mr-2 size-4" />{label}
      </Button>
      <span role="status">{status && t(`mcp.${status}`)}</span>
    </div>
  </div>;
}

export function McpSetup() {
  const { t } = useAppTranslation();
  const [client, setClient] = useState<Client>("codex");
  const setup = setupFor(window.location.origin, client);
  const { version, docs } = clients[client];
  return <details className="my-4 min-w-0 rounded-xl border bg-white text-sm leading-6 [overflow-wrap:anywhere]">
    <summary className="cursor-pointer rounded-xl p-4 text-base font-bold focus-visible:outline-2">
      <Plug aria-hidden="true" className="mx-2 inline size-5" />{t("mcp.setup")}
    </summary>
    {setup ? <div className="grid min-w-0 max-w-3xl gap-4 px-4 pb-5">
      <label className="grid gap-1 font-semibold">{t("mcp.client")}
        <select value={client} onChange={event => setClient(event.target.value as Client)}
          className="min-h-11 w-full max-w-sm rounded-lg border bg-white px-3 text-base focus-visible:outline-2">
          {(Object.keys(clients) as Client[]).map(key =>
            <option key={key} value={key}>{t(`mcp.client_${key}`)}</option>)}
        </select>
      </label>
      <ol key={client} className="grid min-w-0 list-decimal gap-4 pl-5 marker:font-bold">
        <li>{t("mcp.getSecret", { environment: setup.environment, variable: setup.variable })}</li>
        <li className="space-y-2">
          <p>{t(`mcp.steps_${client}`)}</p>
          <strong>{setup.environment} · {window.location.hostname}</strong>
          <CopyText value={setup.url} label={t("mcp.copyUrl")} />
          <CopyText value={setup.snippet} label={t("mcp.copySetup")} />
          <p className="text-slate-700">{t(`mcp.check_${client}`, { version, date: "2026-12-14" })}{" "}
            <a className="underline underline-offset-2" href={docs} target="_blank" rel="noopener noreferrer">{t("mcp.docs")}</a>
          </p>
        </li>
        <li><p>{t("mcp.verify")}</p><blockquote className="my-2 border-l-4 pl-3 font-semibold">{t("mcp.prompt")}</blockquote>
          <p>{t("mcp.expected")}</p></li>
      </ol>
      <details className="border-t pt-3">
        <summary className="cursor-pointer py-1 font-semibold">{t("mcp.troubleshoot")}</summary>
        <ul className="grid list-disc gap-1 pl-5">
          {(["transport", "unauthorized", "forbidden", "offline"] as const).map(key => <li key={key}>{t(`mcp.${key}`)}</li>)}
        </ul>
      </details>
    </div> : <p className="px-4 pb-4">{t("mcp.unknownOrigin")}</p>}
  </details>;
}
