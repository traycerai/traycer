import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { GitChangedFile } from "@traycer/protocol/host";
import { GitChangedFileRow } from "@/components/epic-canvas/git-diff/git-changed-file-row";
import { NO_HIGHLIGHT, type HighlightRanges } from "@/lib/git/path-highlight";

import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { LIST_ROW_SELECTED_CLASS } from "@/components/ui/list-row";
afterEach(() => {
  cleanup();
});

function makeFile(args: {
  readonly path: string;
  readonly previousPath: string | null;
}): GitChangedFile {
  return {
    path: args.path,
    previousPath: args.previousPath,
    status: "modified",
    stage: "unstaged",
    insertions: 3,
    deletions: 1,
    isBinary: false,
    sizeBytes: 0,
    stagedOid: null,
    worktreeOid: null,
  };
}

function withStatus(
  file: GitChangedFile,
  status: GitChangedFile["status"],
): GitChangedFile {
  return { ...file, status };
}

function renderRow(args: {
  readonly file: GitChangedFile;
  readonly density: "panel" | "tile";
  readonly active: boolean;
  readonly pathRanges: HighlightRanges;
}) {
  return render(
    <GitChangedFileRow
      file={args.file}
      density={args.density}
      active={args.active}
      leading={null}
      trailing={null}
      showStats
      pathRanges={args.pathRanges}
      onClick={() => {}}
      onDoubleClick={undefined}
      ariaExpanded={undefined}
      nested={false}
      className={undefined}
    />,
  );
}

function renderNestedPanelRow(file: GitChangedFile) {
  return render(
    <GitChangedFileRow
      file={file}
      density="panel"
      active={false}
      leading={null}
      trailing={null}
      showStats
      pathRanges={NO_HIGHLIGHT}
      onClick={() => {}}
      onDoubleClick={undefined}
      ariaExpanded={undefined}
      nested
      className={undefined}
    />,
  );
}

describe("GitChangedFileRow panel density", () => {
  it("shows the basename with the dimmed directory and counts", () => {
    renderRow({
      file: makeFile({ path: "src/routes/epic/index.ts", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });

    const row = screen.getByRole("button", {
      name: "Modified index.ts in src/routes/epic",
    });
    expect(row.textContent).toContain("index.ts");
    expect(row.textContent).toContain("src/routes/epic");
    expect(row.textContent).toContain("+3");
    expect(row.textContent).toContain("-1");
    expect(screen.getByText("+3").className).toContain("text-success");
    expect(screen.getByText("+3").className).not.toContain("emerald");
    expect(screen.getByText("-1").className).toContain("text-destructive");
    expect(screen.getByText("-1").className).not.toContain("text-red");
    expect(screen.getByText("+3").parentElement?.className).toContain(
      "absolute",
    );
    expect(screen.getByText("+3").parentElement?.className).not.toContain(
      "z-10",
    );
  });

  it("keeps the whole file name in the row beside its folder", () => {
    renderRow({
      file: makeFile({
        path: "clients/gui-app/src/components/epic-canvas/git-diff/selected-repo-changes-section-state.test.tsx",
        previousPath: null,
      }),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });

    expect(
      screen.getByText("selected-repo-changes-section-state.test.tsx"),
    ).toBeDefined();
    const directory = screen.getByText(
      "clients/gui-app/src/components/epic-canvas/git-diff",
    );
    // The folder gives up its start, so its last part stays in view.
    expect(directory.parentElement?.style.direction).toBe("rtl");
  });

  it("uses semantic Git status tone classes", () => {
    const added = renderRow({
      file: withStatus(
        makeFile({ path: "src/added.ts", previousPath: null }),
        "added",
      ),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });
    expect(screen.getByLabelText("Added").className).toContain("text-success");
    expect(screen.getByLabelText("Added").className).not.toContain("emerald");
    added.unmount();

    const modified = renderRow({
      file: makeFile({ path: "src/modified.ts", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });
    expect(screen.getByLabelText("Modified").className).toContain(
      "text-warning",
    );
    expect(screen.getByLabelText("Modified").className).not.toContain("amber");
    modified.unmount();

    renderRow({
      file: withStatus(
        makeFile({ path: "src/deleted.ts", previousPath: null }),
        "deleted",
      ),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });
    expect(screen.getByLabelText("Deleted").className).toContain(
      "text-destructive",
    );
    expect(screen.getByLabelText("Deleted").className).not.toContain(
      "text-red",
    );
  });

  it("keeps a matched dotfile as one truncating filename segment", () => {
    renderRow({
      file: makeFile({ path: ".env", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: [[0, 3]],
    });

    expect(screen.getByText(".env").parentElement?.className).toContain(
      "truncate",
    );
  });

  it("keeps a matched trailing-dot filename as one truncating segment", () => {
    renderRow({
      file: makeFile({ path: "README.", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: [[0, 6]],
    });

    expect(screen.getByText("README.").parentElement?.className).toContain(
      "truncate",
    );
  });

  it("splits matched multi-dot filenames at the final extension", () => {
    renderRow({
      file: makeFile({ path: "src/vite.config.local.ts", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: [[4, 20]],
    });

    expect(
      screen.getByText("vite.config.local").parentElement?.className,
    ).toContain("truncate");
    expect(screen.getByText(".ts").className).toContain("shrink-0");
  });

  it("highlights a filename match that spans the stem and extension", () => {
    const { container } = renderRow({
      file: makeFile({ path: "readme.md", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: [[4, 7]],
    });

    const marked = Array.from(container.querySelectorAll("mark")).map(
      (mark) => mark.textContent,
    );
    expect(marked).toEqual(["me", ".m"]);
  });

  it("omits the directory for repository-root files", () => {
    renderRow({
      file: makeFile({ path: "README.md", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });

    const row = screen.getByRole("button", { name: "Modified README.md" });
    expect(row.textContent).not.toContain("Repository root");
  });

  it("indents nested panel rows beneath their section header", () => {
    renderNestedPanelRow(
      makeFile({ path: "src/routes/epic/index.ts", previousPath: null }),
    );

    const row = screen.getByRole("button", {
      name: "Modified index.ts in src/routes/epic",
    });
    expect(row.className).toContain("pl-7");
    expect(row.className).toContain("pr-1");
    expect(row.className).not.toContain("px-1");
  });

  it("emphasizes matched characters across the filename and directory", () => {
    // "src/routes/epic/index.ts": match "routes" (dir, 4-9) and "index" (file,
    // 16-20) so both displayed spans get highlight <mark>s.
    const ranges: HighlightRanges = [
      [4, 9],
      [16, 20],
    ];
    const { container } = renderRow({
      file: makeFile({ path: "src/routes/epic/index.ts", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: ranges,
    });

    const marks = Array.from(container.querySelectorAll("mark"));
    const marked = marks.map((mark) => mark.textContent);
    expect(marked).toContain("routes");
    expect(marked).toContain("index");
  });

  it("uses no native title - the Radix path tooltip owns row hover", () => {
    renderRow({
      file: makeFile({ path: "src/app.tsx", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });

    const row = screen.getByRole("button", {
      name: "Modified app.tsx in src",
    });
    expect(row.getAttribute("title")).toBeNull();
  });

  it("marks the active row with aria-current and the list's selected fill", () => {
    renderRow({
      file: makeFile({ path: "src/app.tsx", previousPath: null }),
      density: "panel",
      active: true,
      pathRanges: NO_HIGHLIGHT,
    });

    const row = screen.getByRole("button", {
      name: "Modified app.tsx in src",
    });
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(row.className).toContain(LIST_ROW_SELECTED_CLASS);
    // Regression: the class merger used to misread text-ui-sm as a color and
    // drop it once a text color joined the merge, so the active row
    // rendered at the larger inherited font size. `cn` only classifies it
    // because `cn.config.mjs` registers the `--text-*` tokens.
    expect(row.className).toContain("text-ui-sm");
  });

  it("reveals the counts in flow on a coarse pointer, where hover never fires", () => {
    renderRow({
      file: makeFile({ path: "src/app.tsx", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });

    const stats = screen.getByText("+3").parentElement;
    expect(stats?.className).toContain("group-hover:flex");
    expect(stats?.className).toContain("pointer-coarse:flex");
    // In flow, not the hover overlay: nothing may cover the row's tail on a
    // surface where the overlay can never be dismissed by moving a cursor away.
    expect(stats?.className).toContain("pointer-coarse:static");
  });

  it("gives touch rows the 44px tap target without changing mouse density", () => {
    renderRow({
      file: makeFile({ path: "src/app.tsx", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });

    const row = screen.getByRole("button", {
      name: "Modified app.tsx in src",
    });
    expect(row.className).toContain("min-h-6");
    expect(row.className).toContain("pointer-coarse:min-h-11");
  });

  it("leaves inactive rows without aria-current", () => {
    renderRow({
      file: makeFile({ path: "src/app.tsx", previousPath: null }),
      density: "panel",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });

    const row = screen.getByRole("button", {
      name: "Modified app.tsx in src",
    });
    expect(row.getAttribute("aria-current")).toBeNull();
  });
});

describe("GitChangedFileRow tile density", () => {
  it("keeps the full-path tooltip", () => {
    renderRow({
      file: makeFile({ path: "src/app.tsx", previousPath: null }),
      density: "tile",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });

    // Scoped to the FILENAME, not the row: the row also carries the status
    // badge, which owns its own tooltip at this density.
    const row = screen.getByRole("button", { name: "Modified app.tsx" });
    expect(tooltipTextNear(within(row).getByText("app.tsx"))).toBe(
      "src/app.tsx",
    );
  });

  it("keeps the status badge's own tooltip separate from the path", () => {
    // One tooltip per hover target: hovering the badge must explain the STATUS,
    // not repeat the path.
    renderRow({
      file: makeFile({ path: "src/app.tsx", previousPath: null }),
      density: "tile",
      active: false,
      pathRanges: NO_HIGHLIGHT,
    });

    const row = screen.getByRole("button", { name: "Modified app.tsx" });
    expect(tooltipTextNear(within(row).getByLabelText("Modified"))).toBe(
      "Modified",
    );
  });
});
