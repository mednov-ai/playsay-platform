import { useRef, useState } from "react";
import type { McpTokenInfo, McpTokenReceipt } from "../../../generated/playsay-api";
import { KeyRound } from "lucide-react";
import { Button } from "../../../components/ui/button";
import { useAppTranslation } from "../../../shared/i18n";
import { apiJson } from "../../../shared/api/http";
import { authConfig } from "../../../shared/api/auth";
import { setupFor } from "./McpSetup";
import { ApiError } from "../../../shared/api/errors";

const rights = {
  "catalog:read": "scopeCatalog", "catalog:organize": "scopeOrganize", "catalog:images": "scopeImages", "context:read": "scopeContext", "drafts:write": "scopeDrafts",
  "schedule:read": "scopeWindows", "schedule:create": "scopeCreate",
  "schedule:reschedule": "scopeMove", "schedule:cancel": "scopeCancel",
  "games:publish": "scopePublish", "lessons:assign": "scopeAssign",
} as const;
type Scope = keyof typeof rights;
type Info = Omit<McpTokenInfo, "status" | "scopes"> & { status: "ACTIVE" | "REVOKED" | "EXPIRED"; scopes: Scope[] };
type Change = { item: Info; op: "revoke" | "rotate" };
const states = { ACTIVE: "active", REVOKED: "revoked", EXPIRED: "expired" } as const;

function McpRights() {
  const { t } = useAppTranslation();
  const [selected, setSelected] = useState<string[]>(["catalog:read"]);
  function toggle(scope: string, checked: boolean) {
    setSelected(current => {
      if (checked) return [...current, scope];
      const next = current.filter(value => value !== scope);
      if (!next.includes("catalog:read")) return next.filter(value => !value.startsWith("catalog:"));
      if (!next.includes("catalog:organize")) return next.filter(value => value !== "catalog:images");
      return next;
    });
  }
  return <fieldset className="grid gap-2 text-sm"><legend className="mb-2 font-bold">{t("mcp.rights")}</legend>
    {Object.entries(rights).map(([scope, key]) => <label key={scope} className="flex items-start gap-2">
      <input className="mt-1" type="checkbox" name="scopes" value={scope} checked={selected.includes(scope)}
        disabled={(scope === "catalog:organize" && !selected.includes("catalog:read")) ||
          (scope === "catalog:images" && !selected.includes("catalog:organize"))}
        onChange={event => toggle(scope, event.target.checked)} />{t(`mcp.${key}`)}
    </label>)}
  </fieldset>;
}

export function McpTokens({ subject, name }: { subject: string; name: string }) {
  const { t, i18n } = useAppTranslation();
  const endpoint = typeof window === "undefined" ? null : setupFor(window.location.origin, "codex")?.url;
  const dialog = useRef<HTMLDialogElement>(null);
  const [formKey, setFormKey] = useState(0);
  const [list, setList] = useState<Info[]>([]);
  const [change, setChange] = useState<Change>();
  const [secret, setSecret] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<"failed" | "recent" | "repeat" | "disabled">();
  const generation = useRef(0);
  const root = `/api/admin/user-management/users/${encodeURIComponent(subject)}/mcp-tokens`;
  const date = (n: number) => new Date(n).toLocaleString(i18n.language);
  const close = () => {
    generation.current++;
    setSecret(""); setChange(undefined); setCopied(false); setList([]); setBusy(false); setNotice(undefined);
    setFormKey(value => value + 1);
    dialog.current?.close();
  };
  async function run(body?: Record<string, unknown>, action?: Change) {
    const current = ++generation.current;
    setBusy(true); setNotice(undefined); setCopied(false);
    try {
      if (body) {
        const path = action ? `${root}/${action.item.id}/${action.op}` : root;
        const result = await apiJson<Pick<McpTokenReceipt, "secret">>(path, {
          method: "POST", cache: "no-store", body: JSON.stringify({ ...body, commandId: crypto.randomUUID() }),
        }, authConfig);
        if (current !== generation.current) return;
        setChange(undefined);
        if (result.secret) setSecret(result.secret);
        else if (action?.op !== "revoke") setNotice("repeat");
      }
      const rows = await apiJson<Info[]>(root, { method: "GET", cache: "no-store" }, authConfig);
      if (current === generation.current) setList(rows);
    } catch (error) {
      if (current !== generation.current) return;
      if (!body && error instanceof ApiError && error.status === 404) setNotice("disabled");
      else setNotice(error instanceof ApiError && error.status === 403 ? "recent" : "failed");
    } finally { if (current === generation.current) setBusy(false); }
  }
  return <>
    <Button type="button" className="mt-2" variant="outline" onClick={() => { dialog.current?.showModal(); void run(); }}>
      <KeyRound size={16} aria-hidden />{t("mcp.title")}
    </Button>
    <dialog ref={dialog} onCancel={close} aria-label={t("mcp.title")} className="m-auto max-h-[90dvh] w-[min(34rem,94vw)] overflow-auto rounded-2xl bg-white p-5 text-foreground shadow-xl backdrop:bg-black/40">
      <div className="grid gap-4 break-words">
        <h2 className="text-xl font-extrabold">{t("mcp.title")}</h2>
        <p>{t("mcp.teacher")} · {name}</p>
        {endpoint && <div className="break-all text-sm">{t("mcp.endpoint")} · {endpoint}</div>}
        {notice && <p role="alert">{t(`mcp.${notice}`)}</p>}
        {busy && <p role="status">{t("mcp.busy")}</p>}
        {secret ? <div className="grid min-w-0 gap-3">
          <strong>{t("mcp.warning")}</strong>
          <code className="select-all break-all rounded-xl bg-muted p-3">{secret}</code>
          <Button type="button" onClick={async () => {
            try { await navigator.clipboard.writeText(secret); setCopied(true); } catch { setNotice("failed"); }
          }}>{t(copied ? "mcp.copied" : "mcp.copy")}</Button>
        </div> : notice === "disabled" ? null : change ? <div className="grid gap-3">
          <strong>{t(`mcp.${change.op}`)} · {change.item.label} · {change.item.id.slice(0, 8)}</strong>
          <Button type="button" disabled={busy} onClick={() => void run({ version: change.item.version }, change)}>{t("mcp.confirm")}</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setChange(undefined)}>{t("mcp.cancel")}</Button>
        </div> : <>
          {list.map((row) => <section key={row.id} className="grid min-w-0 gap-1 rounded-xl border p-3 text-sm">
            <strong className="break-all">{row.label} · {row.id.slice(0, 8)} · {t(`mcp.${states[row.status]}`)}</strong>
            <p>{row.scopes.map((scope) => t(`mcp.${rights[scope]}`)).join(", ")}</p>
            <p>{t("mcp.issued")} · {date(row.issuedAt)}</p><p>{t("mcp.expires")} · {date(row.expiresAt)}</p>
            <p>{row.lastUsed ? `${t("mcp.used")} · ${date(row.lastUsed)}` : t("mcp.never")}</p>
            {row.status !== "REVOKED" && <div className="mt-2 flex flex-wrap gap-2">
              {(["rotate", "revoke"] as const).map((op) =>
                <Button key={op} type="button" variant="outline" disabled={busy} onClick={() => setChange({ item: row, op })}>{t(`mcp.${op}`)}</Button>)}
            </div>}
          </section>)}
          <form key={formKey} className="grid gap-3" onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            void run({ label: fields.get("label"), scopes: fields.getAll("scopes") });
          }}>
            <label className="grid gap-1 text-sm font-bold">{t("mcp.name")}
              <input required name="label" maxLength={100} pattern=".*\S.*" className="playsay-input" />
            </label>
            <McpRights />
            <Button className="h-auto whitespace-normal" disabled={busy || notice === "failed"} type="submit">{t("mcp.issue")}</Button>
          </form>
        </>}
        <Button type="button" variant="outline" onClick={close}>{t("mcp.close")}</Button>
      </div>
    </dialog>
  </>;
}
