import { describe, expect, it } from "vitest";

import {
  compareEpicIndexActivity,
  compareEpicIndexArtifactSortKeys,
  compareEpicIndexArtifacts,
  compareEpicIndexFolderSortKeys,
  compareEpicIndexFolders,
  compareEpicIndexNameKeys,
  compareEpicIndexNames,
  epicIndexArtifactSortKey,
  epicIndexFolderSortKey,
  epicIndexNameKey,
} from "@traycer/protocol/host/epic/index-order";
import type {
  EpicIndexArtifact,
  EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";

function artifact(
  id: string,
  title: string,
  createdAt: number,
  updatedAt: number,
): EpicIndexArtifact {
  return {
    kind: "spec",
    id,
    title,
    parentId: null,
    folderName: id,
    layout: "file",
    relativePath: null,
    createdAt,
    updatedAt,
    createdManually: false,
  };
}

const SORTS: readonly EpicIndexSort[] = (
  ["updated", "created", "name"] as const
).flatMap((field) =>
  (["asc", "desc"] as const).map((direction) => ({ field, direction })),
);

// Precomposed and decomposed e-acute, mixed case and a prefix pair.
const NAMES: readonly string[] = [
  "café",
  "café",
  "Cafe",
  "cafe",
  "CAFÉ",
  "b",
  "B",
  "a",
  "A",
  "ab",
  "a b",
  "ä",
  "z",
];

const ARTIFACTS: readonly EpicIndexArtifact[] = NAMES.map((name, index) =>
  artifact(`id${index}`, name, (index * 7) % 5, (index * 3) % 4),
);

describe("epic index order", () => {
  describe("names", () => {
    it("treats a precomposed and a decomposed title as one name, so the id breaks the tie", () => {
      // Unnormalised, the decomposed form sorts first ("e" is below "\u00e9");
      // as one name, the lower id does.
      const composed = artifact("a1", "caf\u00e9", 1, 1);
      const decomposed = artifact("a2", "cafe\u0301", 1, 1);

      const order = [decomposed, composed].sort((a, b) =>
        compareEpicIndexArtifacts(a, b, { field: "name", direction: "asc" }),
      );

      expect(order.map((entry) => entry.id)).toEqual(["a1", "a2"]);
    });

    it("orders a name before every longer name it begins", () => {
      expect(compareEpicIndexNames("ab", "abc")).toBeLessThan(0);
      expect(compareEpicIndexNames("abc", "ab")).toBeGreaterThan(0);
    });

    it("folds case first, then orders the unfolded forms by code unit", () => {
      const titles = ["b", "B", "a", "A"].map((title, index) =>
        artifact(`id${index}`, title, 1, 1),
      );

      const order = titles
        .sort((a, b) =>
          compareEpicIndexArtifacts(a, b, { field: "name", direction: "asc" }),
        )
        .map((entry) => entry.title);

      expect(order).toEqual(["A", "a", "B", "b"]);
    });

    it("orders by code unit and consults no locale", () => {
      const order = ["ä", "z"].sort((a, b) =>
        compareEpicIndexFolders(
          { name: a, path: a },
          { name: b, path: b },
          { field: "name", direction: "asc" },
        ),
      );

      expect(order).toEqual(["z", "ä"]);
    });

    it("sorts by name keys into the order the name compare gives, over mixed forms, case and a prefix pair", () => {
      const byKeys = NAMES.map((name) => ({
        name,
        key: epicIndexNameKey(name),
      }))
        .sort((a, b) => compareEpicIndexNameKeys(a.key, b.key))
        .map((entry) => entry.name);

      expect(byKeys).toEqual([...NAMES].sort(compareEpicIndexNames));
    });
  });

  describe("artifact rows", () => {
    it("flips the field by direction and keeps ties by artifact id ascending in both", () => {
      const first = artifact("a1", "same", 5, 5);
      const second = artifact("a2", "same", 5, 5);

      for (const direction of ["asc", "desc"] as const) {
        expect(
          compareEpicIndexArtifacts(first, second, {
            field: "updated",
            direction,
          }),
        ).toBeLessThan(0);
      }
      expect(
        compareEpicIndexArtifacts(
          artifact("a1", "x", 1, 1),
          artifact("a2", "x", 2, 2),
          { field: "updated", direction: "desc" },
        ),
      ).toBeGreaterThan(0);
    });

    it("reads the field the sort names: creation and update orders can disagree", () => {
      const olderButTouched = artifact("a1", "x", 1, 2);
      const newerUntouched = artifact("a2", "x", 2, 1);

      expect(
        compareEpicIndexArtifacts(olderButTouched, newerUntouched, {
          field: "created",
          direction: "asc",
        }),
      ).toBeLessThan(0);
      expect(
        compareEpicIndexArtifacts(olderButTouched, newerUntouched, {
          field: "updated",
          direction: "asc",
        }),
      ).toBeGreaterThan(0);
    });

    it.each(SORTS)(
      "sorts by sort keys into the order the value compare gives under $field $direction",
      (sort) => {
        const byKeys = ARTIFACTS.map((entry) => ({
          entry,
          key: epicIndexArtifactSortKey(entry),
        }))
          .sort((a, b) => compareEpicIndexArtifactSortKeys(a.key, b.key, sort))
          .map(({ entry }) => entry.id);

        const byValues = [...ARTIFACTS]
          .sort((a, b) => compareEpicIndexArtifacts(a, b, sort))
          .map((entry) => entry.id);

        expect(byKeys).toEqual(byValues);
      },
    );
  });

  describe("folder rows", () => {
    it("applies the direction to folders only under a name sort", () => {
      const a = { name: "a", path: "a" };
      const b = { name: "b", path: "b" };

      expect(
        compareEpicIndexFolders(a, b, { field: "name", direction: "asc" }),
      ).toBeLessThan(0);
      expect(
        compareEpicIndexFolders(a, b, { field: "name", direction: "desc" }),
      ).toBeGreaterThan(0);
      expect(
        compareEpicIndexFolders(a, b, { field: "updated", direction: "desc" }),
      ).toBeLessThan(0);
    });

    it("breaks a tie between folders of one name by full path", () => {
      expect(
        compareEpicIndexFolders(
          { name: "docs", path: "a/docs" },
          { name: "docs", path: "b/docs" },
          { field: "name", direction: "desc" },
        ),
      ).toBeLessThan(0);
    });

    it.each(SORTS)(
      "sorts by folder keys into the order the value compare gives under $field $direction",
      (sort) => {
        const folders = NAMES.map((name, index) => ({
          name,
          path: `${index % 3}/${name}`,
        }));

        const byKeys = folders
          .map((folder) => ({ folder, key: epicIndexFolderSortKey(folder) }))
          .sort((a, b) => compareEpicIndexFolderSortKeys(a.key, b.key, sort))
          .map(({ folder }) => folder.path);

        const byValues = [...folders]
          .sort((a, b) => compareEpicIndexFolders(a, b, sort))
          .map((folder) => folder.path);

        expect(byKeys).toEqual(byValues);
      },
    );
  });

  describe("keys", () => {
    it("survive structuredClone and compare the same after it", () => {
      const sort: EpicIndexSort = { field: "name", direction: "asc" };
      const keys = ARTIFACTS.map(epicIndexArtifactSortKey);
      const cloned = structuredClone(keys);

      expect(cloned).toEqual(keys);
      const before = [...keys].sort((a, b) =>
        compareEpicIndexArtifactSortKeys(a, b, sort),
      );
      const after = [...cloned].sort((a, b) =>
        compareEpicIndexArtifactSortKeys(a, b, sort),
      );
      expect(after.map((key) => key.id)).toEqual(before.map((key) => key.id));
    });
  });

  describe("activity", () => {
    it("orders by length first, then by code unit, and compares equal values as 0", () => {
      expect(compareEpicIndexActivity("9", "10")).toBeLessThan(0);
      expect(compareEpicIndexActivity("100", "99")).toBeGreaterThan(0);
      expect(compareEpicIndexActivity("123", "124")).toBeLessThan(0);
      expect(compareEpicIndexActivity("7", "7")).toBe(0);
    });
  });
});
