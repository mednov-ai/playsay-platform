// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../shared/i18n";
import type { ScheduledLesson, LessonMaterial } from "../../../shared/api/types";
import { LessonPreparationPanel } from "./LessonPreparationPanel";

vi.mock("../../lesson-access/ui/LessonAdmissionPanel", () => ({ LessonAdmissionPanel: () => null }));
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("Catalog rollback", () => {
  it("keeps the existing selected material ID and does not write when the original picker reopens", async () => {
    vi.stubEnv("VITE_TEACHER_MATERIAL_CATALOG_ENABLED", "false");
    await i18n.changeLanguage("en");
    const update = vi.fn();
    render(
      <LessonPreparationPanel
        lesson={
          {
            id: "lesson",
            participants: [],
            workMode: "SHARED",
            status: "PLANNED",
            materialId: "old",
          } as unknown as ScheduledLesson
        }
        materials={[
          { id: "old", title: "Old material", status: "PUBLISHED", isLessonMaterial: true } as LessonMaterial,
        ]}
        disabled={false}
        message={null}
        onAssignMaterial={update}
        onBack={vi.fn()}
        onCopyLinks={vi.fn()}
        onOpenMaterials={vi.fn()}
        onStart={vi.fn()}
      />,
    );
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("old");
    expect(screen.queryByRole("button", { name: "Choose a material" })).toBeNull();
    expect(update).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: "" } });
    expect(update).toHaveBeenCalledWith("lesson", null);
  });
});
