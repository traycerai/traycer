import { describe, expect, it } from "vitest";
import {
  compareEpicIndexArtifacts,
  compareEpicIndexFolders,
} from "../epic-index-order";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { entryOf } from "../__testing__/epic-index-fixtures";

function artifact(
  id: string,
  title: string,
  updatedAt: number,
): EpicIndexArtifact {
  return entryOf(id, { title, updatedAt }).artifact;
}

describe("epic index order", () => {
  it("treats a precomposed and a decomposed title as one name, so the id breaks the tie", () => {
    const composed = artifact("a2", "café", 1);
    const decomposed = artifact("a1", "café", 1);

    const order = [composed, decomposed].sort((a, b) =>
      compareEpicIndexArtifacts(a, b, { field: "name", direction: "asc" }),
    );

    expect(order.map((entry) => entry.id)).toEqual(["a1", "a2"]);
  });

  it("folds case first, then orders the unfolded forms by code unit", () => {
    const titles = ["b", "B", "a", "A"].map((title, index) =>
      artifact(`id${index}`, title, 1),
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

  it("flips the field by direction and keeps ties by artifact id ascending in both", () => {
    const first = artifact("a1", "same", 5);
    const second = artifact("a2", "same", 5);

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
        artifact("a1", "x", 1),
        artifact("a2", "x", 2),
        {
          field: "updated",
          direction: "desc",
        },
      ),
    ).toBeGreaterThan(0);
  });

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
});
