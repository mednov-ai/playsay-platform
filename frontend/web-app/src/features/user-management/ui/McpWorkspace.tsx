import { ApiError } from "../../../shared/api/errors";
import { McpSetup } from "./McpSetup";
import { useEffect, useState } from "react";
import type { McpConnection } from "../../../generated/playsay-api";
import { useAppTranslation } from "../../../shared/i18n";
import { apiJson } from "../../../shared/api/http";
import { authConfig } from "../../../shared/api/auth";
import { Button } from "../../../components/ui/button";

const connections = "/api/mcp-workspace/connections";
export function McpConnections() {
  const { t } = useAppTranslation();
  const [enabled, setEnabled] = useState(false);
  const [rows, setRows] = useState<McpConnection[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    const signal = new AbortController();
    void apiJson<McpConnection[]>(connections, { method: "GET", signal: signal.signal, cache: "no-store" }, authConfig)
      .then(data => { setRows(data); setEnabled(true); })
      .catch(reason => {
        if (signal.signal.aborted || (reason instanceof ApiError && reason.status === 404)) return;
        setEnabled(true);
        setError(true);
      });
    return () => signal.abort();
  }, []);
  async function toggle(row: McpConnection) {
    if (!row.autoPublish && !window.confirm(t("mcp.audience"))) return;
    setError(false); setBusy(true);
    try {
      const updated = await apiJson<McpConnection>(`${connections}/${row.id}`, {
        method: "PUT", cache: "no-store", body: JSON.stringify({ autoPublish: !row.autoPublish }),
      }, authConfig);
      setRows(current => current.map(item => item.id === row.id ? updated : item));
    } catch { setError(true); } finally { setBusy(false); }
  }
  if (!enabled) return null;
  if (!rows.length) return <><McpSetup />{error && <p role="alert">{t("mcp.failed")}</p>}</>;
  return <><McpSetup /><section className="my-4 grid gap-3 rounded-xl border bg-white p-5">
    <h2 className="text-lg font-bold">{t("mcp.auto")}</h2>
    <p>{t("mcp.audience")}</p>
    {rows.map(row => <label key={row.id} className="flex items-center gap-3 break-all">
      <input type="checkbox" checked={row.autoPublish} disabled={busy} onChange={() => void toggle(row)} />
      {row.label} · {row.id.slice(0, 8)}
    </label>)}
    {error && <p role="alert">{t("mcp.failed")}</p>}
  </section></>;
}

type Plan = { title: string; minutes: number; total: number; difference: number; steps: { label?: string; minutes: number; unavailable?: boolean }[] };
type Preview = { kind: "plan"; payload: Plan } | { kind: "candidate" | "feedback" | "homework"; payload: string | null };
export function McpPreview({ id }: { id: string }) {
  const { t } = useAppTranslation();
  const [data, setData] = useState<Preview>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const signal = new AbortController();
    void apiJson<Preview>(`/api/mcp-workspace/preview/${encodeURIComponent(id)}`, {
      method: "GET", signal: signal.signal, cache: "no-store",
    }, authConfig).then(setData).catch(() => { if (!signal.signal.aborted) setFailed(true); });
    return () => signal.abort();
  }, [id]);
  return <section className="mx-auto my-6 grid w-full max-w-3xl gap-4 rounded-2xl border bg-white p-5">
    <h1 className="text-xl font-bold">{t("mcp.preview")}</h1>
    {failed ? <p role="alert">{t("mcp.failed")}</p> : !data ? <p role="status">{t("mcp.busy")}</p> :
      data.kind === "plan" ? <>
        <h2 className="font-bold">{data.payload.title}</h2>
        <ol className="grid list-decimal gap-2 pl-6">{data.payload.steps.map((step, index) =>
          <li key={index}>{step.unavailable ? t("mcp.unavailable") : step.label} · {step.minutes} {t("mcp.min")}</li>)}</ol>
        <p>{data.payload.total} / {data.payload.minutes} {t("mcp.min")} · Δ {data.payload.difference} {t("mcp.min")}</p>
      </> : data.kind === "candidate" ? (data.payload ? <img src={`data:image/jpeg;base64,${data.payload}`} alt={t("mcp.preview")} className="w-full rounded-lg" /> :
        <p>{t("mcp.snapshot")}</p>) : <p className="whitespace-pre-wrap break-words">{data.payload}</p>}
    <Button onClick={() => window.location.assign("/")}>{t("mcp.close")}</Button>
  </section>;
}
