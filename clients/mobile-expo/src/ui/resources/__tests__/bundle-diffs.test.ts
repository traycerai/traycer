import "../../../live/__tests__/browser-globals";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BundleDiffs, type DiffSource } from "../diff/bundle-diffs";
import { isHunk, parsePatch } from "../diff/lines";

// `DiffRows` also draws. These stand in for what it draws with, so the colouring
// and measuring the class takes from it stay real.
vi.mock("react-native", () => ({
  Pressable: () => null,
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: () => null,
  View: () => null,
}));
vi.mock("../../appearance", () => ({ useAppearance: () => null }));
vi.mock("../../parts", () => ({ AppText: () => null, Symbol: () => null }));
vi.mock("../files/CodeView", () => ({
  displayText: (text: string) => text,
  MONO: "mono",
}));
vi.mock("../files/preferences", () => ({
  useCodeSize: () => 12,
  useDiffPreferences: () => null,
}));

const rows = parsePatch(
  ["@@ -9,2 +9,2 @@", "-const a = 1;", "+const answer = 42;", " a;", ""].join(
    "\n",
  ),
);
const newSide = Array.from({ length: 10 }, (_, index) =>
  index === 8 ? "const answer = 42;" : "a;",
);
const source: DiffSource<string> = {
  keyOf: (file) => file,
  pathOf: (file) => file,
  revisionOf: () => "1",
  pageSize: 4,
  read: async (files) =>
    files.map(() => ({ rows, isBinary: false, truncatedAfter: null })),
  readNewSide: async () => newSide,
};

beforeAll(() => {
  vi.stubGlobal("requestIdleCallback", (work: () => void) => setTimeout(work));
});

describe("BundleDiffs", () => {
  async function loaded() {
    const diffs = new BundleDiffs<string>();
    diffs.want(["a.ts"], source);
    await vi.waitFor(() => expect(diffs.colours().has("a.ts")).toBe(true));
    return diffs;
  }

  it("measures the rows it shows", async () => {
    const diffs = await loaded();
    expect(diffs.snapshot().get("a.ts")).toMatchObject({
      longest: "const answer = 42;".length,
      last: 10,
    });
  });

  it("leaves the rows' snapshot alone when colours arrive", async () => {
    const diffs = new BundleDiffs<string>();
    const seen: unknown[] = [];
    diffs.subscribe(() => {
      if (diffs.colours().size === 0) seen.push(diffs.snapshot());
      else expect(diffs.snapshot()).toBe(seen.at(-1));
    });
    diffs.want(["a.ts"], source);
    await vi.waitFor(() => expect(diffs.colours().has("a.ts")).toBe(true));
  });

  it("drops the old colours when a gap opens, then gives new ones", async () => {
    const diffs = await loaded();
    const gap = diffs.snapshot().get("a.ts")?.rows.find(isHunk);
    if (gap === undefined) throw new Error("No gap");
    const before = diffs.colours().get("a.ts");
    await diffs.openGap("a.ts", source, gap);
    expect(diffs.colours().has("a.ts")).toBe(false);
    await vi.waitFor(() => expect(diffs.colours().has("a.ts")).toBe(true));
    const after = diffs.colours().get("a.ts");
    expect(after).toHaveLength(diffs.snapshot().get("a.ts")?.rows.length ?? 0);
    expect(after?.length).toBeGreaterThan(before?.length ?? 0);
  });
});
