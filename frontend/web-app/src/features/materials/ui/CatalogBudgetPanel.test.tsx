// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../shared/i18n";
import {
  getCatalogEnrichmentBudget,
  updateCatalogEnrichmentBudget,
  type CatalogBudgetView,
} from "../../../shared/api/materialCatalog";
import { CatalogBudgetPanel } from "./CatalogBudgetPanel";

vi.mock("../../../shared/api/materialCatalog", async (original) => ({
  ...(await original<typeof import("../../../shared/api/materialCatalog")>()),
  getCatalogEnrichmentBudget: vi.fn(),
  updateCatalogEnrichmentBudget: vi.fn(),
}));

const usage = (calls: number, usd: number) => ({ calls, inputTokens: calls * 2000, outputTokens: calls * 500, usd });
const view: CatalogBudgetView = {
  externalEnabled: true,
  priced: true,
  inputUsdPerMillion: 1,
  outputUsdPerMillion: 4,
  ceilings: { callsPerHour: 24, callsPerDay: 96, usdPerDay: 1, usdPerMonth: 20 },
  limits: { callsPerHour: 24, callsPerDay: 96, usdPerDay: 1, usdPerMonth: 20 },
  hour: usage(1, 0.004),
  day: usage(3, 0.012),
  month: usage(10, 0.04),
};

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.mocked(getCatalogEnrichmentBudget).mockResolvedValue(view);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CatalogBudgetPanel", () => {
  it("shows usage for the hour, day and month with the ceilings", async () => {
    render(<CatalogBudgetPanel />);
    expect(await screen.findByText("OpenAI recognition is on.")).toBeInTheDocument();
    const today = screen.getByRole("row", { name: /Today \(UTC\)/ });
    expect(today).toHaveTextContent("3");
    expect(today).toHaveTextContent("$0.012");
    expect(screen.getByLabelText("Dollars per day")).toHaveValue(1);
    expect(screen.getByText("Up to $20.00")).toBeInTheDocument();
  });

  it("saves limits within the ceiling and refuses values above it", async () => {
    vi.mocked(updateCatalogEnrichmentBudget).mockResolvedValue({
      ...view,
      limits: { ...view.limits, usdPerDay: 0.5 },
    });
    render(<CatalogBudgetPanel />);
    const daily = await screen.findByLabelText("Dollars per day");
    fireEvent.change(daily, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    expect(await screen.findByText("Enter non-negative values no higher than the ceiling.")).toBeInTheDocument();
    expect(updateCatalogEnrichmentBudget).not.toHaveBeenCalled();

    fireEvent.change(daily, { target: { value: "0.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    await waitFor(() =>
      expect(updateCatalogEnrichmentBudget).toHaveBeenCalledWith({
        callsPerHour: 24,
        callsPerDay: 96,
        usdPerDay: 0.5,
        usdPerMonth: 20,
      }),
    );
    expect(await screen.findByText("Limits saved.")).toBeInTheDocument();
  });

  it("explains when external recognition is switched off", async () => {
    vi.mocked(getCatalogEnrichmentBudget).mockResolvedValue({ ...view, externalEnabled: false });
    render(<CatalogBudgetPanel />);
    expect(await screen.findByText(/OpenAI recognition is off/)).toBeInTheDocument();
  });
});
