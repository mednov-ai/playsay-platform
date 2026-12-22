import { describe, expect, it } from "vitest";
import { emptyAnnotationContent } from "../../classroom/model/annotation";
import { homeworkLooksEmpty, homeworkMaterialTraits } from "./homeworkEffort";

const doc = (...types: string[]) => ({ pages: [{ blocks: types.map((type, index) => ({ id: `b${index}`, type })) }] });
const base = {
  activeSeconds: 0,
  annotations: emptyAnnotationContent(),
  answers: {},
  gameActiveSeconds: 0,
  thresholdSeconds: 30,
};

describe("homework effort", () => {
  it("names the kind of material for the warning", () => {
    expect(homeworkMaterialTraits(doc("image")).kind).toBe("picture");
    expect(homeworkMaterialTraits(doc("text", "htmlGame")).kind).toBe("game");
    expect(homeworkMaterialTraits(doc("image", "fillGaps")).kind).toBe("other");
    expect(homeworkMaterialTraits(null).kind).toBe("other");
  });

  it("treats an untouched picture worksheet as empty and any mark as work", () => {
    expect(homeworkLooksEmpty({ ...base, document: doc("image") })).toBe(true);
    expect(homeworkLooksEmpty({ ...base, activeSeconds: 600, document: doc("image") })).toBe(true);
    const annotations = { ...emptyAnnotationContent(), elements: [{ id: "1", kind: "text" }] } as never;
    expect(homeworkLooksEmpty({ ...base, annotations, document: doc("image") })).toBe(false);
  });

  it("counts game time only from the threshold", () => {
    expect(homeworkLooksEmpty({ ...base, document: doc("htmlGame"), gameActiveSeconds: 29 })).toBe(true);
    expect(homeworkLooksEmpty({ ...base, document: doc("htmlGame"), gameActiveSeconds: 30 })).toBe(false);
  });

  it("ignores blank answers and accepts real ones", () => {
    const blank = { gaps: { type: "fillGaps", items: { a: "  " } } };
    expect(homeworkLooksEmpty({ ...base, answers: { gaps: { items: { a: " " } } }, document: doc("fillGaps") })).toBe(true);
    expect(homeworkLooksEmpty({ ...base, answers: blank, document: doc("fillGaps") })).toBe(true);
    expect(homeworkLooksEmpty({ ...base, answers: { gaps: { items: { a: "cat" } } }, document: doc("fillGaps") })).toBe(false);
  });

  it("accepts reading material after enough time on the page", () => {
    expect(homeworkLooksEmpty({ ...base, activeSeconds: 10, document: doc("text") })).toBe(true);
    expect(homeworkLooksEmpty({ ...base, activeSeconds: 45, document: doc("text") })).toBe(false);
  });
});
