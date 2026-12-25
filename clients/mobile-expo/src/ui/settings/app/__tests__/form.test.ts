import { expect, it } from "vitest";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { PRESET_VALUES } from "@/lib/layout/layout-presets";
import type { RegionId } from "@/lib/layout/region-id";
import { orderedFields, regionDisplay } from "../layout/form";

const values = PRESET_VALUES.default;

function offered(region: RegionId) {
  return regionDisplay(region, values)?.options.map((option) => option.label);
}

it.each<[RegionId, string[]]>([
  ["minimap", ["Shown", "Hidden"]],
  ["todo", ["Full row", "Chip", "Hidden"]],
  ["access", ["Icon and label", "Icon only"]],
  ["toolActivity", ["Open", "Closed"]],
  ["thinking", ["Open", "Closed", "Hidden"]],
  ["railFileTree", ["Shown", "In More"]],
  ["railPullRequests", ["Auto", "Shown", "In More"]],
])("offers %s its own display options", (region, labels) => {
  expect(offered(region)).toEqual(labels);
});

it("has no display control for a region that is only styled", () => {
  expect(regionDisplay("model", values)).toBeNull();
});

it("shows a hidden sized region as hidden rather than by its size", () => {
  const hidden = {
    ...values,
    todo: { ...values.todo, shown: "hidden" as const },
  };
  expect(regionDisplay("todo", values)?.value).toBe("full");
  expect(regionDisplay("todo", hidden)?.value).toBe("hidden");
});

it("locks the Bots panel only", () => {
  expect(regionDisplay("railBots", values)?.locked).not.toBeNull();
  expect(regionDisplay("railFileTree", values)?.locked).toBeNull();
});

it("orders pinned fields as arranged, unlisted ones last", () => {
  const options = ["a", "used", "b", "output"].map((value) => ({
    value,
    label: value,
  }));
  expect(
    orderedFields(options, {
      ...DEFAULT_ARRANGEMENT,
      pinnedContextFieldOrder: ["output", "used"],
    }).map((option) => option.value),
  ).toEqual(["output", "used", "a", "b"]);
});
