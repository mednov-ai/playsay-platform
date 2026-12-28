// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VocabularySpeakButton } from "./VocabularySpeakButton";

vi.mock("../../../shared/i18n", () => ({ useAppTranslation: () => ({ t: (key: string) => key }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function stubVoices(voices: object[]) {
  const speech = { cancel: vi.fn(), getVoices: () => voices, speak: vi.fn() };
  vi.stubGlobal("speechSynthesis", speech);
  vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
  return speech;
}

it("speaks the word again on every press with an English device voice", () => {
  const speech = stubVoices([{ lang: "ru-RU", localService: true }, { lang: "en-GB", localService: true }]);
  render(<VocabularySpeakButton text="garden" />);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(screen.getByRole("button"));

  expect(speech.speak).toHaveBeenCalledTimes(2);
  expect(speech.speak.mock.calls[0][0]).toMatchObject({ text: "garden", lang: "en-GB", rate: 0.85 });
});

it("says so when the device has no English voice", () => {
  const speech = stubVoices([{ lang: "ru-RU", localService: true }]);
  render(<VocabularySpeakButton text="garden" />);
  fireEvent.click(screen.getByRole("button"));

  expect(speech.speak).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("vocabulary.practice.word.noVoice");
});
