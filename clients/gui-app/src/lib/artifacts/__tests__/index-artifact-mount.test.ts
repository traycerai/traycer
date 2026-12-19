import { describe, expect, it } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { EpicIndexPinnedRow } from "@traycer/protocol/host/epic/index-subscribe";
import { indexArtifactMountFor } from "@/lib/artifacts/index-artifact-paths";

const PLANS: EpicIndexPinnedRow["ancestors"][number] = {
  step: "artifact",
  id: "plans",
  kind: "spec",
  title: "Plans",
  folderName: "plans",
  relativePath: null,
};
const DOCS: EpicIndexPinnedRow["ancestors"][number] = {
  step: "folder",
  path: "docs",
  name: "docs",
};

function htmlRow(
  fields: {
    readonly layout: "folder" | "file";
    readonly folderName: string;
    readonly relativePath: string | null;
  },
  ancestors: EpicIndexPinnedRow["ancestors"],
): EpicIndexPinnedRow {
  const { artifact } = entryOf("page", {
    kind: "html",
    relativePath: fields.relativePath,
  });
  return {
    artifact: {
      ...artifact,
      layout: fields.layout,
      folderName: fields.folderName,
    },
    childCount: 0,
    ancestors,
  };
}

function filesNamed(...paths: string[]): Record<string, unknown> {
  return Object.fromEntries(paths.map((path) => [path, {}]));
}

const FOLDER_PAGE = htmlRow(
  { layout: "folder", folderName: "report", relativePath: null },
  [PLANS],
);
const RENAMED_FILE_PAGE = htmlRow(
  { layout: "file", folderName: "guide", relativePath: "docs/guide-2.html" },
  [PLANS, DOCS],
);
const MOVED_FILE_PAGE = htmlRow(
  { layout: "file", folderName: "guide", relativePath: "guide.html" },
  [PLANS],
);
const FILE_PAGE = htmlRow(
  { layout: "file", folderName: "guide", relativePath: "docs/guide.html" },
  [PLANS, DOCS],
);

describe("indexArtifactMountFor", () => {
  it("mounts a folder-layout page at its folder, opening index.html", () => {
    expect(
      indexArtifactMountFor(FOLDER_PAGE, filesNamed("index.html"), null),
    ).toEqual({
      treePath: "plans/report",
      entryPath: "index.html",
      placedAt: "plans/report",
    });
  });

  it("mounts a file-layout page keyed by its file name at the folder the file sits in", () => {
    expect(
      indexArtifactMountFor(FILE_PAGE, filesNamed("guide.html"), null),
    ).toEqual({
      treePath: "plans/docs",
      entryPath: "guide.html",
      placedAt: "plans/docs",
    });
  });

  it("mounts a file-layout page keyed under its plain folder at the folder above it", () => {
    expect(
      indexArtifactMountFor(FILE_PAGE, filesNamed("docs/guide.html"), null),
    ).toEqual({
      treePath: "plans",
      entryPath: "docs/guide.html",
      placedAt: "plans/docs",
    });
  });

  it("splits the path at an explicit entry that ends it", () => {
    expect(
      indexArtifactMountFor(FOLDER_PAGE, filesNamed(), "report/index.html"),
    ).toEqual({
      treePath: "plans",
      entryPath: "report/index.html",
      placedAt: "plans/report",
    });
  });

  it("mounts an explicit entry that is not the entry file's name by the folders it shares with it", () => {
    expect(
      indexArtifactMountFor(
        FOLDER_PAGE,
        filesNamed("index.html"),
        "other.html",
      ),
    ).toEqual({
      treePath: "plans/report",
      entryPath: "other.html",
      placedAt: "plans/report",
    });
  });

  it("mounts a renamed file-layout page, saved under one key, at the outer folder its key names", () => {
    expect(
      indexArtifactMountFor(
        RENAMED_FILE_PAGE,
        filesNamed("docs/guide.html"),
        null,
      ),
    ).toEqual({
      treePath: "plans",
      entryPath: "docs/guide.html",
      placedAt: "plans/docs",
    });
  });

  it("mounts a page whose entry folders no longer meet the file's under the nearest artifact ancestor", () => {
    expect(
      indexArtifactMountFor(MOVED_FILE_PAGE, filesNamed(), "docs/guide.html"),
    ).toEqual({
      treePath: "plans",
      entryPath: "docs/guide.html",
      placedAt: "plans",
    });
  });

  it("gives null for a file-layout page of two keys, neither ending the entry file's path", () => {
    expect(
      indexArtifactMountFor(FILE_PAGE, filesNamed("a.html", "b.html"), null),
    ).toBeNull();
  });

  it("gives null for a folder-layout page with no index.html", () => {
    expect(
      indexArtifactMountFor(FOLDER_PAGE, filesNamed("other.html"), null),
    ).toBeNull();
  });
});
