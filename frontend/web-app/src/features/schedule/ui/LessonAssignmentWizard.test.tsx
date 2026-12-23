// @vitest-environment jsdom
// @vitest-environment-options { "url": "http://localhost/" }

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../../app/AppProviders";
import type { AdminUserProfile, LessonMaterial, ScheduledLessonInput } from "../../../shared/api/playsay";
import { i18n } from "../../../shared/i18n";
import { LegacyMaterialListContext } from "../../materials/model/legacyMaterialList";
import { LessonAssignmentWizard } from "./LessonAssignmentWizard";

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

afterEach(cleanup);
beforeAll(async () => i18n.changeLanguage("ru"));

describe("LessonAssignmentWizard", () => {
  it("starts with a focused student step and exposes the four-step journey", () => {
    const markup = renderToStaticMarkup(
      <AppProviders>
        <LessonAssignmentWizard
          disabled={false}
          lessonOptions={[]}
          managedStudentMessage={null}
          materials={[]}
          onClose={() => undefined}
          onCreate={async () => null}
          onCreateManagedStudent={async () => null}
          onOpenMaterials={() => undefined}
          onPrepare={() => undefined}
          open
          studentUsers={[]}
        />
      </AppProviders>,
    );

    expect(markup).toContain("Назначить урок");
    expect(markup).toContain("Кого будем учить?");
    expect(markup).toContain("Ученики");
    expect(markup).toContain("Время");
    expect(markup).toContain("Материал");
    expect(markup).toContain("Проверка");
  });

  it("keeps template selection explicit and submits no material as an explicit choice", async () => {
    const onCreate = vi.fn(async (_input: ScheduledLessonInput) => null);
    const loadAll = vi.fn(async () => undefined);
    render(
      <AppProviders><LegacyMaterialListContext.Provider value={loadAll}>
        <LessonAssignmentWizard
          disabled={false}
          lessonOptions={[{ id: "template-1", label: "Starter · Hello", materialId: "material-1" }]}
          managedStudentMessage={null}
          materials={[{ id: "material-1", title: "Hello cards", status: "PUBLISHED", cefrLevel: "A1", blockCount: 4 }] as LessonMaterial[]}
          onClose={() => undefined}
          onCreate={onCreate}
          onCreateManagedStudent={async () => null}
          onOpenMaterials={() => undefined}
          onPrepare={() => undefined}
          open
          studentUsers={[{ subject: "student-1", username: "student.one", displayName: "Student One" }] as AdminUserProfile[]}
        />
      </LegacyMaterialListContext.Provider></AppProviders>,
    );

    fireEvent.click(screen.getByText("Открыть список учеников").closest("button")!);
    fireEvent.click(screen.getByRole("checkbox", { name: /Student One/ }));
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    expect(loadAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Дальше/ }));
    expect(loadAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Дальше/ }));
    expect(loadAll).toHaveBeenCalledTimes(1);

    const noMaterial = screen.getByRole("button", { name: /Без материала/ });
    expect(noMaterial).toHaveAttribute("aria-pressed", "true");
    expect(noMaterial.closest(".playsay-schedule-material-option--single")).not.toBeNull();
    const templateSelect = screen.getByRole("combobox");
    expect(templateSelect).toHaveValue("");

    fireEvent.change(templateSelect, { target: { value: "template-1" } });
    expect(screen.getByRole("button", { name: /Hello cards/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(noMaterial);
    expect(noMaterial).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /Дальше/ }));
    expect(screen.getByText("Без материала")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Назначить/ }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate.mock.calls[0][0]).toMatchObject({
      lessonTemplateId: "template-1",
      materialId: null,
      inheritTemplateMaterial: false,
      participantSubjects: ["student-1"],
    });
  });
  it("creates a lesson for one anonymous guest with automatic entry and no students", async () => {
    const onCreate = vi.fn(async (_input: ScheduledLessonInput) => null);
    render(
      <AppProviders>
        <LessonAssignmentWizard
          disabled={false}
          lessonOptions={[]}
          managedStudentMessage={null}
          materials={[]}
          onClose={() => undefined}
          onCreate={onCreate}
          onCreateManagedStudent={async () => null}
          onOpenMaterials={() => undefined}
          onPrepare={() => undefined}
          open
          studentUsers={[]}
        />
      </AppProviders>,
    );

    const next = () => screen.getByRole("button", { name: /Дальше/ });
    const autoAdmit = screen.getByRole("checkbox", { name: "Разрешить автоматический вход анонимного пользователя по ссылке" });
    expect(screen.getByRole("checkbox", { name: "Разрешить гостям входить по ссылке без учётной записи" })).toBeChecked();
    expect(autoAdmit).not.toBeChecked();

    fireEvent.click(autoAdmit);
    expect(screen.getByLabelText("Максимум гостей")).toHaveValue(1);
    expect(next()).toBeEnabled();
    fireEvent.click(next());
    fireEvent.click(next());
    fireEvent.click(next());
    expect(screen.getByText("Автоматически, до 1 гостя")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Назначить/ }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate.mock.calls[0][0]).toMatchObject({
      type: "INDIVIDUAL",
      participantSubjects: [],
      guestAccess: { enabled: true, autoAdmit: true, maxGuests: 1 },
    });
  });

  it("makes a lesson with a student and guest seats a group lesson that needs teacher approval", async () => {
    const onCreate = vi.fn(async (_input: ScheduledLessonInput) => null);
    render(
      <AppProviders>
        <LessonAssignmentWizard
          disabled={false}
          lessonOptions={[]}
          managedStudentMessage={null}
          materials={[]}
          onClose={() => undefined}
          onCreate={onCreate}
          onCreateManagedStudent={async () => null}
          onOpenMaterials={() => undefined}
          onPrepare={() => undefined}
          open
          studentUsers={[{ subject: "student-1", username: "student.one", displayName: "Student One" }] as AdminUserProfile[]}
        />
      </AppProviders>,
    );

    fireEvent.click(screen.getByText("Открыть список учеников").closest("button")!);
    fireEvent.click(screen.getByRole("checkbox", { name: /Student One/ }));
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    fireEvent.change(screen.getByLabelText("Максимум гостей"), { target: { value: "3" } });
    for (let index = 0; index < 3; index += 1) fireEvent.click(screen.getByRole("button", { name: /Дальше/ }));
    fireEvent.click(screen.getByRole("button", { name: /Назначить/ }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate.mock.calls[0][0]).toMatchObject({
      type: "GROUP",
      participantSubjects: ["student-1"],
      guestAccess: { enabled: true, autoAdmit: false, maxGuests: 3 },
    });
  });

  it.each([
    ["one student", ["Student One"], "INDIVIDUAL", "С подтверждением, до 1 гостя"],
    ["two students", ["Student One", "Student Two"], "GROUP", "С подтверждением, до 20 гостей"],
  ])("leaves the default entry with approval to the server for %s", async (_case, students, type, summary) => {
    const onCreate = vi.fn(async (_input: ScheduledLessonInput) => null);
    renderWizard(onCreate);
    chooseStudents(students);
    for (let index = 0; index < 3; index += 1) fireEvent.click(screen.getByRole("button", { name: /Дальше/ }));
    expect(screen.getByText(summary)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Назначить/ }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate.mock.calls[0][0]).toMatchObject({ guestAccess: null, type });
  });

  it("makes a lesson with a student and automatic guest entry a group lesson", async () => {
    const onCreate = vi.fn(async (_input: ScheduledLessonInput) => null);
    renderWizard(onCreate);
    chooseStudents(["Student One"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Разрешить автоматический вход анонимного пользователя по ссылке" }));
    for (let index = 0; index < 3; index += 1) fireEvent.click(screen.getByRole("button", { name: /Дальше/ }));
    fireEvent.click(screen.getByRole("button", { name: /Назначить/ }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate.mock.calls[0][0]).toMatchObject({ guestAccess: { enabled: true, autoAdmit: true, maxGuests: 1 }, type: "GROUP" });
  });

  it("needs a student once guest entry is closed", () => {
    renderWizard(vi.fn(async () => null));
    fireEvent.click(screen.getByRole("checkbox", { name: "Разрешить гостям входить по ссылке без учётной записи" }));
    expect(screen.getByRole("button", { name: /Дальше/ })).toBeDisabled();
  });

  it("tells the server explicitly that the teacher closed guest entry", async () => {
    const onCreate = vi.fn(async (_input: ScheduledLessonInput) => null);
    render(
      <AppProviders>
        <LessonAssignmentWizard
          disabled={false}
          lessonOptions={[]}
          managedStudentMessage={null}
          materials={[]}
          onClose={() => undefined}
          onCreate={onCreate}
          onCreateManagedStudent={async () => null}
          onOpenMaterials={() => undefined}
          onPrepare={() => undefined}
          open
          studentUsers={[{ subject: "student-1", username: "student.one", displayName: "Student One" }] as AdminUserProfile[]}
        />
      </AppProviders>,
    );

    fireEvent.click(screen.getByText("Открыть список учеников").closest("button")!);
    fireEvent.click(screen.getByRole("checkbox", { name: /Student One/ }));
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Разрешить гостям входить по ссылке без учётной записи" }));
    for (let index = 0; index < 3; index += 1) fireEvent.click(screen.getByRole("button", { name: /Дальше/ }));
    fireEvent.click(screen.getByRole("button", { name: /Назначить/ }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate.mock.calls[0][0]).toMatchObject({
      guestAccess: { enabled: false, autoAdmit: false, maxGuests: 0 },
      participantSubjects: ["student-1"],
      type: "INDIVIDUAL",
    });
  });
});

function renderWizard(onCreate: (input: ScheduledLessonInput) => Promise<null>) {
  render(
    <AppProviders>
      <LessonAssignmentWizard
        disabled={false}
        lessonOptions={[]}
        managedStudentMessage={null}
        materials={[]}
        onClose={() => undefined}
        onCreate={onCreate}
        onCreateManagedStudent={async () => null}
        onOpenMaterials={() => undefined}
        onPrepare={() => undefined}
        open
        studentUsers={[
          { subject: "student-1", username: "student.one", displayName: "Student One" },
          { subject: "student-2", username: "student.two", displayName: "Student Two" },
        ] as AdminUserProfile[]}
      />
    </AppProviders>,
  );
}

function chooseStudents(names: string[]) {
  fireEvent.click(screen.getByText("Открыть список учеников").closest("button")!);
  names.forEach((name) => fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(name) })));
  fireEvent.click(screen.getByRole("button", { name: "Применить" }));
}
