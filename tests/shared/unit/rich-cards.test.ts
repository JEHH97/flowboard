import { describe, expect, it } from "vitest";
import {
  createCustomFieldSchema,
  dependencyWouldCycle,
  validateCustomFieldValue,
} from "@shared/domain/rich-cards";

describe("rich cards domain", () => {
  it("detects dependency cycles", () => {
    const edges = [
      { cardId: "a", dependsOnCardId: "b" },
      { cardId: "b", dependsOnCardId: "c" },
    ];
    expect(dependencyWouldCycle(edges, "c", "a")).toBe(true);
    expect(dependencyWouldCycle(edges, "a", "c")).toBe(false);
    expect(dependencyWouldCycle(edges, "a", "a")).toBe(true);
  });
  it("validates custom field definitions", () => {
    expect(
      createCustomFieldSchema.safeParse({
        name: "Stage",
        type: "select",
        options: ["A"],
      }).success,
    ).toBe(true);
    expect(
      createCustomFieldSchema.safeParse({
        name: "Stage",
        type: "select",
        options: [],
      }).success,
    ).toBe(false);
    expect(
      createCustomFieldSchema.safeParse({
        name: "Note",
        type: "text",
        options: ["A"],
      }).success,
    ).toBe(false);
  });
  it("validates custom field values by type", () => {
    expect(
      validateCustomFieldValue({ type: "number", options: [] }, 3),
    ).toBeNull();
    expect(
      validateCustomFieldValue({ type: "number", options: [] }, "3"),
    ).toBeTruthy();
    expect(
      validateCustomFieldValue({ type: "select", options: ["A"] }, "B"),
    ).toBeTruthy();
    expect(
      validateCustomFieldValue({ type: "date", options: [] }, "2026-12-27"),
    ).toBeNull();
    expect(
      validateCustomFieldValue({ type: "text", options: [] }, null),
    ).toBeNull();
  });
});
