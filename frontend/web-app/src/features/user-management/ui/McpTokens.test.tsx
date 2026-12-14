// @vitest-environment jsdom
// @vitest-environment-options { "url": "http://localhost/" }
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { i18n } from "../../../shared/i18n";
import { ApiError } from "../../../shared/api/errors";
import { McpTokens } from "./McpTokens";
import { McpConnections, McpPreview } from "./McpWorkspace";

vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size; },
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
});

const api = vi.hoisted(() => vi.fn());
vi.mock("../../../shared/api/http", () => ({ apiJson: api }));
vi.mock("../../../shared/api/auth", () => ({ authConfig: {} }));

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value() { this.open = false; } });
});
afterEach(() => { cleanup(); api.mockReset(); vi.restoreAllMocks(); });
const row = { id: "00000000-0000-4000-8000-000000000001", label: "Home", version: 1, status: "ACTIVE",
  issuedAt: 100, expiresAt: 32000000000, scopes: ["catalog:read"] };

it.each(["ru","en","de","fr"])("clears the one-time receipt in %s", async locale => {
  await i18n.changeLanguage(locale);
  const t = (key: string) => i18n.t(`mcp.${key}` as "mcp.title");
  const button = (key: string) => screen.getByRole("button", { name: t(key) });
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ item: row, secret: "one-time-test-value" }).mockResolvedValue([row]);
  render(<McpTokens name="Test" subject="teacher" />);
  fireEvent.click(button("title"));
  await waitFor(() => expect(button("issue")).toBeEnabled());
  const organize = screen.getByLabelText(t("scopeOrganize"));
  const images = screen.getByLabelText(t("scopeImages"));
  expect(organize).not.toBeChecked();
  expect(images).toBeDisabled();
  fireEvent.click(organize);
  expect(images).toBeEnabled();
  expect(images).not.toBeChecked();
  fireEvent.click(images);
  expect(images).toBeChecked();
  fireEvent.click(organize);
  expect(images).toBeDisabled();
  expect(images).not.toBeChecked();
  fireEvent.change(screen.getByLabelText(t("name")), { target: { value: row.label } });
  fireEvent.click(button("issue"));
  expect(await screen.findByText("one-time-test-value")).toBeVisible();
  expect(JSON.parse(api.mock.calls[1][1].body).scopes).toEqual(["catalog:read"]);
  fireEvent.click(button("close"));
  expect(screen.queryByText("one-time-test-value")).toBeNull();
  fireEvent.click(button("title"));
  await waitFor(() => expect(button("revoke")).toBeEnabled());
  fireEvent.click(button("revoke"));
  expect(api).toHaveBeenCalledTimes(4);
  fireEvent.click(button("confirm"));
  await waitFor(() => expect(api).toHaveBeenCalledTimes(6));
  expect(api.mock.calls[4][0]).toContain("/revoke");
  expect(screen.queryByText("one-time-test-value")).toBeNull();
});

it("explains disabled MCP without offering token issuance", async () => {
  await i18n.changeLanguage("ru");
  api.mockRejectedValueOnce(new ApiError(404, "NOT_FOUND", ""));
  render(<McpTokens name="Test" subject="teacher" />);
  fireEvent.click(screen.getByRole("button", { name: i18n.t("mcp.title") }));
  expect(await screen.findByRole("alert")).toHaveTextContent(i18n.t("mcp.disabled"));
  expect(screen.queryByRole("button", { name: i18n.t("mcp.issue") })).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
});

it("requires owner confirmation before sharing", async () => {
  api.mockResolvedValue([{ ...row, autoPublish: false }]);
  vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<McpConnections />);
  fireEvent.click(await screen.findByRole("checkbox"));
  expect(api).toHaveBeenCalledTimes(1);
});

it("renders draft markup only as private text", async () => {
  api.mockResolvedValue({ kind: "feedback", payload: "<img src=untrusted>" });
  render(<McpPreview id={row.id} />);
  expect(await screen.findByText("<img src=untrusted>")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
});

it.each(["ru", "en", "de", "fr"])("offers four independent scheduling rights in %s", async locale => {
  await i18n.changeLanguage(locale);
  api.mockResolvedValue([]);
  render(<McpTokens name="Test" subject="teacher" />);
  fireEvent.click(screen.getByRole("button", { name: i18n.t("mcp.title") }));
  const schedule = (await screen.findAllByRole("checkbox")).filter(el => (el as HTMLInputElement).value.startsWith("schedule:"));
  expect(schedule).toHaveLength(4);
  for (const checkbox of schedule) {
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toBeEnabled();
    fireEvent.click(checkbox);
    expect(schedule.filter(el => (el as HTMLInputElement).checked)).toEqual([checkbox]);
    fireEvent.click(checkbox);
  }
});

it.each(["empty", "error", "disabled"])("teacher guide with %s connections", async state => {
  await i18n.changeLanguage("ru");
  if (state === "empty") api.mockResolvedValue([]);
  else api.mockRejectedValue(new ApiError(state === "disabled" ? 404 : 503, "ERROR", ""));
  render(<McpConnections />);
  if (state === "disabled") {
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(i18n.t("mcp.setup"))).toBeNull();
  } else {
    expect(await screen.findByText(i18n.t("mcp.setup"))).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
  }
});

it("reports an interrupted issue and clears the old form before retry", async () => {
  await i18n.changeLanguage("ru");
  api.mockResolvedValueOnce([]).mockRejectedValueOnce(new ApiError(503, "ERROR", "")).mockResolvedValue([]);
  render(<McpTokens name="Test" subject="teacher" />);
  const button = (key: "title" | "issue" | "close") => screen.getByRole("button", { name: i18n.t(`mcp.${key}`) });
  fireEvent.click(button("title"));
  await waitFor(() => expect(button("issue")).toBeEnabled());
  fireEvent.change(screen.getByLabelText(i18n.t("mcp.name")), { target: { value: "Terminal" } });
  fireEvent.click(button("issue"));
  expect(await screen.findByRole("alert")).toHaveTextContent(i18n.t("mcp.failed"));
  expect(button("issue")).toBeDisabled();
  fireEvent.click(button("close"));
  fireEvent.click(button("title"));
  await waitFor(() => expect(button("issue")).toBeEnabled());
  expect(screen.getByLabelText(i18n.t("mcp.name"))).toHaveValue("");
  expect(api).toHaveBeenCalledTimes(3);
});

it("requires confirmation to rotate and never displays the replacement twice", async () => {
  await i18n.changeLanguage("ru");
  api.mockResolvedValueOnce([row]).mockResolvedValueOnce({ secret: "replacement-test-value" }).mockResolvedValue([row]);
  render(<McpTokens name="Test" subject="teacher" />);
  const button = (key: "title" | "rotate" | "confirm" | "close") => screen.getByRole("button", { name: i18n.t(`mcp.${key}`) });
  fireEvent.click(button("title"));
  await waitFor(() => expect(button("rotate")).toBeEnabled());
  fireEvent.click(button("rotate"));
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(button("confirm"));
  expect(await screen.findByText("replacement-test-value")).toBeVisible();
  expect(api.mock.calls[1][0]).toContain("/rotate");
  fireEvent.click(button("close"));
  fireEvent.click(button("title"));
  await waitFor(() => expect(button("rotate")).toBeEnabled());
  expect(screen.queryByText("replacement-test-value")).toBeNull();
});
