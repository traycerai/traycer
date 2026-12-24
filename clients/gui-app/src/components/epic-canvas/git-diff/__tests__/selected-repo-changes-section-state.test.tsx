import { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  GitChangedFileV11,
  GitListChangedFilesResponseV11,
  SubmoduleChangeset,
  SubmodulePointer,
} from "@traycer/protocol/host";
import type { GitListChangedFilesSubscriptionResult } from "@/hooks/git/use-git-list-changed-files-subscription";
import type { GitListChangedFilesWithSubmodulesResult } from "@/hooks/git/use-git-list-changed-files-with-submodules";
import type { GitPanelSelectedRepo } from "@/stores/epics/git-panel-store";
import { useGitPanelStore } from "@/stores/epics/git-panel-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { GitChangedFilesView } from "../git-changed-files-view";
import { SelectedRepoChanges } from "../selected-repo-changes";
import { expectModuleHeaderPreview } from "./git-module-header-test-utils";

vi.mock("../bundle-open-button", () => ({
  BundleOpenButton: (props: { readonly group: string }) => (
    <button type="button" aria-label={`Open ${props.group}`} />
  ),
}));

vi.mock("../git-flat-file-list", () => ({
  GitFlatFileList: (props: {
    readonly runningDir: string;
    readonly files: ReadonlyArray<GitChangedFileV11>;
  }) => (
    <div data-testid={`flat-list-${props.runningDir}`}>
      {props.files.map((changedFile) => (
        <span key={changedFile.path}>{changedFile.path}</span>
      ))}
    </div>
  ),
}));

const normalPointer: SubmodulePointer = {
  kind: "normal",
  recordedPinSha: "1111111111",
  submoduleHeadSha: "2222222222",
  diverged: true,
  commitChanged: true,
  modifiedContent: true,
  untrackedContent: false,
};

const rootSelected: GitPanelSelectedRepo = {
  hostId: "host-1",
  rootRunningDir: "/repo",
  repoRoot: "/repo",
};

const EMPTY_SUBSCRIPTION: GitListChangedFilesSubscriptionResult = {
  data: null,
  error: null,
  isPending: false,
  repoState: null,
  repoMode: null,
  pollStartedAtMs: null,
  watcherStatus: null,
};

function file(path: string): GitChangedFileV11 {
  return {
    path,
    previousPath: null,
    status: "modified",
    stage: "unstaged",
    isBinary: false,
    insertions: 1,
    deletions: 0,
    sizeBytes: 10,
    stagedOid: null,
    worktreeOid: null,
    gitlink: null,
  };
}

function stagedFile(path: string): GitChangedFileV11 {
  return {
    ...file(path),
    stage: "staged",
  };
}

function gitlink(path: string): GitChangedFileV11 {
  return {
    ...file(path),
    gitlink: normalPointer,
  };
}

function changeset(overrides: Partial<SubmoduleChangeset>): SubmoduleChangeset {
  return {
    repoRoot: "/repo/traycer",
    parentPath: "traycer",
    branch: "main",
    repoState: { kind: "clean" },
    files: [],
    pointer: normalPointer,
    availability: { state: "ok" },
    ...overrides,
  };
}

function response(
  overrides: Partial<GitListChangedFilesResponseV11>,
): GitListChangedFilesResponseV11 {
  return {
    runningDir: "/repo",
    headSha: "deadbeefcafe",
    branch: "development",
    files: [],
    fingerprint: "fp",
    repoMode: "normal",
    repoState: { kind: "clean" },
    submodules: [],
    ...overrides,
  };
}

function snapshotResult(
  data: GitListChangedFilesResponseV11,
): GitListChangedFilesWithSubmodulesResult {
  return { data, isPending: false, error: null };
}

function renderWithClient(children: ReactNode): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>{children}</TooltipProvider>
    </QueryClientProvider>,
  );
}

function renderSelectedChanges(snapshot: GitListChangedFilesResponseV11): void {
  renderWithClient(
    <SelectedRepoChanges
      epicId="epic-1"
      viewTabId="tab-1"
      selected={rootSelected}
      rootLabel="traycer-internal"
      subscription={EMPTY_SUBSCRIPTION}
      snapshot={snapshotResult(snapshot)}
      onRefresh={vi.fn()}
      isRefreshing={false}
    />,
  );
}

function expectInputValue(element: HTMLElement, value: string): void {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected an input element");
  }
  expect(element.value).toBe(value);
}

describe("<SelectedRepoChanges /> module section state", () => {
  beforeEach(() => {
    cleanup();
    vi.useRealTimers();
    window.localStorage.clear();
    useGitPanelStore.setState({ stateByEpicId: {} });
  });

  it("keeps root and submodule section collapse state independent", () => {
    renderSelectedChanges(
      response({
        files: [file("src/root-working.ts"), gitlink("traycer")],
        submodules: [changeset({ files: [file("src/submodule-working.ts")] })],
      }),
    );

    expect(screen.getByText("src/root-working.ts")).toBeDefined();
    expect(screen.getByText("src/submodule-working.ts")).toBeDefined();

    fireEvent.click(
      screen.getAllByRole("button", {
        name: "Changes section, 1 file",
      })[0],
    );

    expect(screen.queryByText("src/root-working.ts")).toBeNull();
    expect(screen.getByText("src/submodule-working.ts")).toBeDefined();
  });

  it("exposes module headers and module-owned sections as expanded buttons", async () => {
    renderSelectedChanges(
      response({
        files: [
          stagedFile("src/root-staged.ts"),
          file("src/root-working.ts"),
          gitlink("traycer"),
        ],
        submodules: [
          changeset({
            files: [
              stagedFile("src/submodule-staged.ts"),
              file("src/submodule-working.ts"),
            ],
          }),
        ],
      }),
    );

    const rootHeader = screen.getByRole("button", {
      name: /traycer-internal\s*2 files\s*development/,
    });
    const submoduleHeader = screen.getByRole("button", {
      name: /traycer\s*submodule\s*2 files\s*main\s*Checkout differs from parent reference/,
    });
    expect(rootHeader.getAttribute("aria-expanded")).toBe("true");
    expect(submoduleHeader.getAttribute("aria-expanded")).toBe("true");
    const previewText = await expectModuleHeaderPreview(
      submoduleHeader,
      "Repository location: /repo/traycer",
    );
    expect(previewText).toContain("Location in folder: traycer");
    expect(previewText).toContain("Branch: main");
    expect(previewText).toContain(
      "Parent reference: Checkout differs from parent reference",
    );
    expect(rootHeader.className).toContain("bg-background");
    expect(rootHeader.className).toContain("hover:bg-muted");
    expect(rootHeader.className).toContain("z-40");
    expect(rootHeader.className).not.toContain("hover:bg-muted/25");
    expect(rootHeader.textContent).toContain("development");
    expect(submoduleHeader.textContent).toContain("main");
    const submoduleKind = within(submoduleHeader).getByTestId(
      "git-module-kind-traycer",
    );
    const submoduleName = within(submoduleHeader).getByText("traycer");
    expect(submoduleKind.className).toContain("shrink-0");
    expect(submoduleName.className).toContain("flex-1");
    expect(submoduleName.className).toContain("truncate");
    expect(rootHeader.querySelector('[data-slot="badge"]')).not.toBeNull();
    expect(submoduleHeader.querySelector('[data-slot="badge"]')).not.toBeNull();

    const stagedSections = screen.getAllByRole("button", {
      name: "Staged section, 1 file",
    });
    const workingSections = screen.getAllByRole("button", {
      name: "Changes section, 1 file",
    });
    expect(stagedSections).toHaveLength(2);
    expect(workingSections).toHaveLength(2);
    expect(stagedSections[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(workingSections[0]?.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(stagedSections[0]);

    expect(stagedSections[0]?.getAttribute("aria-expanded")).toBe("false");
    expect(workingSections[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByText("src/root-staged.ts")).toBeNull();
    expect(screen.getByText("src/root-working.ts")).toBeDefined();
    expect(screen.getByText("src/submodule-staged.ts")).toBeDefined();

    fireEvent.click(submoduleHeader);

    expect(submoduleHeader.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("src/submodule-working.ts")).toBeNull();
    expect(screen.getByText("src/root-working.ts")).toBeDefined();
  });

  it("renders a single repo as direct file sections and filters files only", () => {
    vi.useFakeTimers();
    renderSelectedChanges(
      response({
        branch: "development",
        files: [file("src/root-working.ts")],
      }),
    );

    expect(screen.getByTestId("git-single-repo-changes")).toBeDefined();
    expect(screen.queryByTestId("git-module-header-root")).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Search changed files" }),
    ).toBeDefined();
    expect(screen.getByText("src/root-working.ts")).toBeDefined();

    fireEvent.change(
      screen.getByRole("textbox", { name: "Search changed files" }),
      {
        target: { value: "development" },
      },
    );
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(screen.queryByText("src/root-working.ts")).toBeNull();
    expect(screen.getByTestId("git-no-matching-files")).toBeDefined();
  });

  it("gives the live non-virtualized tree enough height to show its rows", async () => {
    useGitPanelStore.getState().setListLayout("epic-1", "tree");
    renderSelectedChanges(
      response({
        files: [file("src/root-working.ts")],
      }),
    );

    expect(screen.getByTestId("git-single-repo-changes")).toBeDefined();
    const tree = screen.getByTestId("git-pierre-file-tree");
    expect(tree.style.height).toBe("48px");
    await waitFor(() => {
      expect(tree.shadowRoot?.querySelectorAll("[data-item-path]").length).toBe(
        2,
      );
    });

    const directoryRow = tree.shadowRoot?.querySelector(
      'button[data-item-type="folder"]',
    );
    if (!(directoryRow instanceof HTMLButtonElement)) {
      throw new Error("Expected a Pierre directory row");
    }
    fireEvent.click(directoryRow);

    await waitFor(() => expect(tree.style.height).toBe("24px"));
  });

  it("does not reserve extra height for flattened directory segments", async () => {
    useGitPanelStore.getState().setListLayout("epic-1", "tree");
    renderSelectedChanges(
      response({
        files: [
          stagedFile("Profile/components/PlatformRatings.jsx"),
          stagedFile("Trace-20260603T220311.json.gz"),
          stagedFile("Trace-20260604T133730.json.gz"),
          file("backend/controller.js"),
        ],
      }),
    );

    const [stagedTree] = screen.getAllByTestId("git-pierre-file-tree");
    await waitFor(() => {
      expect(
        stagedTree.shadowRoot?.querySelectorAll("[data-item-path]").length,
      ).toBe(4);
    });

    expect(stagedTree.style.height).toBe("96px");
  });

  it("keeps live tree stage headers in the module sticky hierarchy", () => {
    useGitPanelStore.getState().setListLayout("epic-1", "tree");
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(DOMRect.fromRect({ width: 320, height: 36 }));

    renderSelectedChanges(
      response({
        files: [
          stagedFile("src/root-staged.ts"),
          file("src/root-working.ts"),
          gitlink("traycer"),
        ],
        submodules: [changeset({ files: [file("src/submodule-working.ts")] })],
      }),
    );

    const rootModule = screen.getByTestId("git-module-group-root");
    const moduleHeader = within(rootModule).getByTestId(
      "git-module-header-root",
    );
    const treeSections = within(rootModule).getByTestId(
      "git-file-tree-sections",
    );
    const stagedButton = within(rootModule).getByRole("button", {
      name: "Staged section, 1 file",
    });
    const stagedHeader = stagedButton.closest(".sticky");
    const moduleBody = rootModule.querySelector<HTMLElement>(
      '[style*="--git-section-sticky-top"]',
    );

    expect(moduleHeader.className).toContain("sticky");
    expect(moduleHeader.className).toContain("top-0");
    expect(moduleHeader.className).toContain("z-40");
    expect(moduleBody?.style.getPropertyValue("--git-section-sticky-top")).toBe(
      "36px",
    );
    expect(stagedHeader?.className).toContain("sticky");
    expect(stagedHeader?.className).toContain(
      "top-[var(--git-section-sticky-top,0px)]",
    );
    expect(stagedHeader?.className).toContain("z-30");
    expect(treeSections.className).toContain("overflow-visible");
    expect(treeSections.className).not.toContain("overflow-hidden");

    rectSpy.mockRestore();
  });

  it("expands a collapsed module while search reveals a matching file", async () => {
    renderSelectedChanges(
      response({
        files: [gitlink("traycer")],
        submodules: [changeset({ files: [file("src/needle.ts")] })],
      }),
    );

    fireEvent.click(screen.getByTestId("git-module-header-traycer"));
    expect(
      screen
        .getByTestId("git-module-header-traycer")
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.queryByText("src/needle.ts")).toBeNull();

    fireEvent.change(
      screen.getByRole("textbox", {
        name: "Search submodules and files",
      }),
      { target: { value: "needle" } },
    );
    await waitFor(() =>
      expect(screen.getByText("src/needle.ts")).toBeDefined(),
    );

    expect(
      screen
        .getByTestId("git-module-header-traycer")
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(screen.getByText("src/needle.ts")).toBeDefined();

    const user = userEvent.setup();
    screen.getByRole("button", { name: "Clear search" }).focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Search submodules and files" }),
    );

    expect(
      screen
        .getByTestId("git-module-header-traycer")
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.queryByText("src/needle.ts")).toBeNull();
  });

  it("preserves the toggled module header position when a tall module collapses", () => {
    renderSelectedChanges(
      response({
        files: [file("src/root-working.ts"), gitlink("traycer")],
        submodules: [changeset({ files: [file("src/submodule-working.ts")] })],
      }),
    );

    const container = screen.getByTestId("git-module-groups");
    const header = screen.getByTestId("git-module-header-traycer");
    container.scrollTop = 160;
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 20, width: 320, height: 480 }),
    );
    vi.spyOn(header, "getBoundingClientRect")
      .mockReturnValueOnce(
        DOMRect.fromRect({ x: 0, y: 260, width: 320, height: 42 }),
      )
      .mockReturnValueOnce(
        DOMRect.fromRect({ x: 0, y: 120, width: 320, height: 42 }),
      );

    fireEvent.click(header);

    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(container.scrollTop).toBe(20);
  });

  it("debounces changed-file filtering while keeping input updates immediate", () => {
    vi.useFakeTimers();
    renderWithClient(
      <GitChangedFilesView
        epicId="epic-search"
        viewTabId="tab-1"
        hostId="host-1"
        runningDir="/repo"
        files={[file("src/apple.ts"), file("src/banana.ts")]}
      />,
    );

    const input = screen.getByRole("textbox", {
      name: "Filter changed files",
    });
    fireEvent.change(input, { target: { value: "banana" } });

    expectInputValue(input, "banana");
    expect(screen.getByText("src/apple.ts")).toBeDefined();
    expect(screen.getByText("src/banana.ts")).toBeDefined();

    act(() => {
      vi.advanceTimersByTime(149);
    });

    expect(screen.getByText("src/apple.ts")).toBeDefined();
    expect(screen.getByText("src/banana.ts")).toBeDefined();

    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(screen.queryByText("src/apple.ts")).toBeNull();
    expect(screen.getByText("src/banana.ts")).toBeDefined();
  });

  it("clears the changed-file filter immediately from the clear button", async () => {
    renderWithClient(
      <GitChangedFilesView
        epicId="epic-clear"
        viewTabId="tab-1"
        hostId="host-1"
        runningDir="/repo"
        files={[file("src/apple.ts"), file("src/banana.ts")]}
      />,
    );

    fireEvent.change(
      screen.getByRole("textbox", { name: "Filter changed files" }),
      { target: { value: "banana" } },
    );
    await waitFor(() => expect(screen.queryByText("src/apple.ts")).toBeNull());
    expect(screen.queryByText("src/apple.ts")).toBeNull();

    const user = userEvent.setup();
    screen.getByRole("button", { name: "Clear filter" }).focus();
    await user.keyboard("{Enter}");

    expectInputValue(
      screen.getByRole("textbox", { name: "Filter changed files" }),
      "",
    );
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Filter changed files" }),
    );
    expect(screen.getByText("src/apple.ts")).toBeDefined();
    expect(screen.getByText("src/banana.ts")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Clear filter" })).toBeNull();
  });

  it("clears and blurs the changed-file filter on Escape", () => {
    vi.useFakeTimers();
    renderWithClient(
      <GitChangedFilesView
        epicId="epic-escape"
        viewTabId="tab-1"
        hostId="host-1"
        runningDir="/repo"
        files={[file("src/apple.ts"), file("src/banana.ts")]}
      />,
    );

    const input = screen.getByRole("textbox", {
      name: "Filter changed files",
    });
    input.focus();
    fireEvent.change(input, { target: { value: "banana" } });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.queryByText("src/apple.ts")).toBeNull();

    fireEvent.keyDown(input, { key: "Escape" });

    expectInputValue(input, "");
    expect(document.activeElement).not.toBe(input);
    expect(screen.getByText("src/apple.ts")).toBeDefined();
    expect(screen.getByText("src/banana.ts")).toBeDefined();
  });

  it("preserves global section collapse for normal changed-file views", () => {
    renderWithClient(
      <>
        <GitChangedFilesView
          epicId="epic-global"
          viewTabId="tab-1"
          hostId="host-1"
          runningDir="/repo"
          files={[file("src/normal-root.ts")]}
        />
        <GitChangedFilesView
          epicId="epic-global"
          viewTabId="tab-1"
          hostId="host-1"
          runningDir="/repo/traycer"
          files={[file("src/normal-submodule.ts")]}
        />
      </>,
    );

    expect(screen.getByText("src/normal-root.ts")).toBeDefined();
    expect(screen.getByText("src/normal-submodule.ts")).toBeDefined();

    fireEvent.click(
      screen.getAllByRole("button", {
        name: "Changes section, 1 file",
      })[0],
    );

    expect(screen.queryByText("src/normal-root.ts")).toBeNull();
    expect(screen.queryByText("src/normal-submodule.ts")).toBeNull();
  });
});
