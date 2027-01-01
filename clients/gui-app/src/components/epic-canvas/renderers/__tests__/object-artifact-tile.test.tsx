import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type {
  EpicListHtmlArtifactVersionsResponse,
  HtmlArtifactVersion,
  HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { runnerHost } from "@/components/sandbox/__tests__/served-page-test-support";
import { setWebApp } from "@/lib/mobile-app";
import { RunnerHostContext } from "@/providers/runner-host-context";

const EPIC_ID = "epic-1";
const VIEW_TAB_ID = "tab-1";
const SHA = "a".repeat(64);
const PAST_SHA = "b".repeat(64);

const EMPTY_VERSION_PAGE: EpicListHtmlArtifactVersionsResponse = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

const mocks = vi.hoisted(() => ({
  artifacts: { byId: {}, allIds: [] } as ArtifactsSlice,
  tabHostClient: null as {
    requestWithSignal: (...args: unknown[]) => Promise<unknown>;
  } | null,
  sandboxProps: [] as Array<{ readonly source: SandboxSource }>,
  mobile: false,
  handheld: false,
  surfaceProps: [] as Array<{
    readonly artifactId: string;
    readonly viewOnly?: boolean;
  }>,
  // Every argument the tile handed the body-lease hook, null arms included.
  bodyLeases: [] as Array<string | null>,
  fileViewerProps: [] as Array<{
    readonly epicId: string;
    readonly hostId: string;
    readonly name: string;
    readonly sha256: string;
  }>,
  fileViewerMounts: [] as string[],
  downloadProps: [] as Array<{
    readonly source: SandboxSource;
    readonly title: string;
    readonly hostId: string;
  }>,
  versionPage: {
    versions: [],
    nextCursor: null,
    currentVersionNumber: null,
  } as EpicListHtmlArtifactVersionsResponse,
}));

vi.mock("@/lib/mobile-app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mobile-app")>()),
  isMobileApp: () => mocks.mobile,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-coarse-pointer")>()),
  isPhoneOrTabletBrowser: () => mocks.handheld,
}));

// The surface itself is covered by its own tests. What the tile owns is
// whether to mount it and what to tell it.
vi.mock("@/components/canvas-artifact/canvas-artifact-surface", () => ({
  CanvasBoardsSurface: (props: {
    readonly artifactId: string;
    readonly viewOnly?: boolean;
  }) => {
    mocks.surfaceProps.push(props);
    return <div data-testid="canvas-surface" />;
  },
}));

// The viewer has its own tests. What the tile owns is whether a file artifact
// reaches it, with what, and whether a new sha gets a fresh instance.
vi.mock("@/components/epic-canvas/renderers/file-artifact-viewer", () => ({
  FileArtifactViewer: (props: {
    readonly epicId: string;
    readonly hostId: string;
    readonly name: string;
    readonly object: { readonly sha256: string };
  }) => {
    mocks.fileViewerProps.push({
      epicId: props.epicId,
      hostId: props.hostId,
      name: props.name,
      sha256: props.object.sha256,
    });
    // One entry per instance, recorded when it mounts with the sha it first
    // rendered. A changed sha prop on the same instance records nothing.
    const mountedWith = useRef(props.object.sha256);
    useEffect(() => {
      mocks.fileViewerMounts.push(mountedWith.current);
    }, []);
    return <div data-testid="file-viewer" />;
  },
}));

vi.mock("@/lib/epic-selectors", () => ({
  useArtifactById: (id: string | null) =>
    id !== null && Object.hasOwn(mocks.artifacts.byId, id)
      ? mocks.artifacts.byId[id]
      : null,
  useEpicArtifactBodyLease: (id: string | null) => {
    mocks.bodyLeases.push(id);
  },
  // Comments on the tile have their own tests; here the room stays unanswered
  // so the tile renders without its comment layer.
  useEpicCommentRoomAvailability: () => ({ kind: "checking" as const }),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    // Only the html list answers: an html tile's file list is never read.
    useHostQuery: (args: { readonly method: string }) => ({
      data:
        args.method === "epic.listHtmlArtifactVersions"
          ? mocks.versionPage
          : undefined,
      isPending: false,
      isError: false,
      isFetching: false,
      refetch: () => undefined,
    }),
  };
});

vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));

vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [],
}));

vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: () => null,
}));

vi.mock("@/components/html-artifact/html-artifact-download-button", () => ({
  HtmlArtifactDownloadMenuItem: (props: {
    readonly source: SandboxSource;
    readonly title: string;
    readonly hostId: string;
  }) => {
    mocks.downloadProps.push(props);
    return <div data-testid="download-button" />;
  },
}));

vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: <T,>(
    selector: (state: { artifacts: ArtifactsSlice }) => T,
  ): T => selector({ artifacts: mocks.artifacts }),
  // The task is read through its own list, as these artifacts are.
  useMaybeEpicStore: <T,>(_selector: unknown, fallback: T): T => fallback,
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => mocks.tabHostClient,
}));

// jsdom runs no frame; capture what the tile hands the real sandbox so the
// source's field stability survives an unrelated re-render is observable.
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: { readonly source: SandboxSource }) => {
    mocks.sandboxProps.push(props);
    return <div data-testid="sandbox-frame" />;
  },
}));

function artifact(
  overrides: Partial<ArtifactProjection> &
    Pick<ArtifactProjection, "id" | "kind" | "folderName">,
): ArtifactProjection {
  return {
    title: "Untitled",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    ...overrides,
  };
}

function setArtifacts(artifacts: readonly ArtifactProjection[]): void {
  const byId: Record<string, ArtifactProjection> = {};
  const allIds: string[] = [];
  for (const entry of artifacts) {
    byId[entry.id] = entry;
    allIds.push(entry.id);
  }
  mocks.artifacts = { byId, allIds };
}

function node(
  id: string,
  htmlVersion: HtmlArtifactVersionSelection | undefined,
): EpicArtifactRef {
  return {
    id,
    instanceId: `instance-${id}`,
    type: "html",
    name: "node",
    hostId: "host-1",
    ...(htmlVersion === undefined ? {} : { htmlVersion }),
  };
}

function tileTree(ref: EpicArtifactRef, viewTabId: string | null): ReactNode {
  const tile = (
    <TabHostContext.Provider value="host-1">
      <ObjectArtifactTile node={ref} epicId={EPIC_ID} />
    </TabHostContext.Provider>
  );
  // The app mounts every tile under its query client, in a view tab or not.
  return (
    <QueryClientProvider client={new QueryClient()}>
      {viewTabId === null ? (
        tile
      ) : (
        <TooltipProvider delayDuration={0}>
          <EpicViewTabContext.Provider value={viewTabId}>
            {tile}
          </EpicViewTabContext.Provider>
        </TooltipProvider>
      )}
    </QueryClientProvider>
  );
}

// Tile renderers always mount under the tab's host provider.
function tile(id: string): ReactNode {
  return tileTree(node(id, undefined), null);
}

afterEach(() => {
  cleanup();
  setWebApp(false);
  mocks.handheld = false;
  mocks.artifacts = { byId: {}, allIds: [] };
  mocks.tabHostClient = null;
  mocks.sandboxProps = [];
  mocks.mobile = false;
  mocks.surfaceProps = [];
  mocks.bodyLeases = [];
  mocks.fileViewerProps = [];
  mocks.fileViewerMounts = [];
  mocks.downloadProps = [];
  mocks.versionPage = EMPTY_VERSION_PAGE;
});

describe("<ObjectArtifactTile />", () => {
  it("shows an unavailable notice when the artifact is not projected", () => {
    setArtifacts([]);
    render(tile("missing"));

    expect(screen.getByText("Artifact unavailable.")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
  });

  it("mounts a SandboxFrame at the artifact's own folder for a folder-layout html artifact", () => {
    setArtifacts([
      artifact({ id: "docs", kind: "spec", folderName: "docs" }),
      artifact({
        id: "page",
        kind: "html",
        folderName: "report",
        parentId: "docs",
        layout: "folder",
        head: {
          files: {
            "index.html": {
              sha256: SHA,
              byteLength: 10,
              mediaType: "text/html",
              status: "published",
            },
          },
          capturedAt: 1,
        },
      }),
    ]);

    render(tile("page"));

    expect(screen.getByTestId("sandbox-frame")).toBeTruthy();
    const source = mocks.sandboxProps.at(-1)?.source;
    expect(source).toMatchObject({
      kind: "artifact",
      artifactId: "page",
      treePath: "docs/report",
      entryPath: "index.html",
    });
  });

  it("serves a plain html artifact without any canvas or selection flags", () => {
    setArtifacts([
      artifact({
        id: "page",
        kind: "html",
        folderName: "report",
        head: {
          files: {
            "index.html": {
              sha256: SHA,
              byteLength: 10,
              mediaType: "text/html",
              status: "published",
            },
          },
          capturedAt: 1,
        },
      }),
    ]);

    render(tile("page"));

    const source = mocks.sandboxProps.at(-1)?.source;
    expect(source?.kind).toBe("artifact");
    expect(source).not.toHaveProperty("canvas");
    expect(source).not.toHaveProperty("canvasLinks");
  });

  describe("a pinned historical version", () => {
    const PAST: HtmlArtifactVersionSelection = {
      manifest: {
        files: {
          "pages/old.html": {
            sha256: PAST_SHA,
            byteLength: 4,
            mediaType: "text/html",
          },
        },
        capturedAt: 1,
      },
      entryPath: "pages/old.html",
    };

    function htmlWithNewerHead(): ArtifactProjection {
      return artifact({
        id: "page",
        kind: "html",
        folderName: "report",
        title: "Report",
        head: {
          files: {
            "index.html": {
              sha256: SHA,
              byteLength: 10,
              mediaType: "text/html",
              status: "published",
            },
          },
          capturedAt: 2,
        },
      });
    }

    it("serves the pinned bundle and entry page instead of the live head, and exports exactly that bundle on the tab's host", async () => {
      setArtifacts([htmlWithNewerHead()]);

      render(tileTree(node("page", PAST), null));
      // Download is a row of the controls' "More actions" menu.
      await userEvent.click(
        screen.getByRole("button", { name: "More actions" }),
      );

      const source = mocks.sandboxProps.at(-1)?.source;
      expect(source).toMatchObject({
        kind: "artifact",
        artifactId: "page",
        treePath: "report",
        entryPath: "pages/old.html",
      });
      if (source?.kind !== "artifact")
        throw new Error("Expected an artifact source.");
      expect(source.manifest).toBe(PAST.manifest);
      // The ZIP sees the bundle the reader is looking at.
      const download = mocks.downloadProps.at(-1);
      expect(download).toMatchObject({ title: "Report", hostId: "host-1" });
      expect(download?.source).toBe(source);
    });

    it("refuses files that only exist in the latest tree, though the live resolver would serve them", () => {
      const page = htmlWithNewerHead();
      const addedLater = artifact({
        id: "logo",
        kind: "file",
        folderName: "logo.png",
        layout: "file",
        relativePath: "logo.png",
        object: {
          sha256: PAST_SHA,
          byteLength: 3,
          mediaType: "image/png",
          status: "published",
        },
      });
      setArtifacts([page, addedLater]);
      const view = render(tile("page"));
      const live = mocks.sandboxProps.at(-1)?.source;
      if (live?.kind !== "artifact") {
        throw new Error("Expected a latest artifact source.");
      }
      // The control: the same projection does resolve it for Latest.
      expect(
        live.resolveOutsideReference("logo.png", new AbortController().signal),
      ).not.toBeNull();

      view.rerender(tileTree(node("page", PAST), null));

      const pinned = mocks.sandboxProps.at(-1)?.source;
      if (pinned?.kind !== "artifact")
        throw new Error("Expected an artifact source.");
      expect(
        pinned.resolveOutsideReference(
          "logo.png",
          new AbortController().signal,
        ),
      ).toBeNull();
    });
  });

  it("mounts a SandboxFrame at the parent's folder with the relativePath entry for a loose html artifact", () => {
    setArtifacts([
      artifact({ id: "docs", kind: "spec", folderName: "docs" }),
      artifact({
        id: "weather",
        kind: "html",
        folderName: "",
        parentId: "docs",
        layout: "file",
        relativePath: "weather.html",
        head: {
          files: {
            "weather.html": {
              sha256: SHA,
              byteLength: 10,
              mediaType: "text/html",
              status: "published",
            },
          },
          capturedAt: 1,
        },
      }),
    ]);

    render(tile("weather"));

    const source = mocks.sandboxProps.at(-1)?.source;
    expect(source).toMatchObject({
      kind: "artifact",
      artifactId: "weather",
      treePath: "docs",
      entryPath: "weather.html",
    });
  });

  describe("a canvas artifact", () => {
    const CANVAS_HEAD = {
      files: {
        "index.html": {
          sha256: SHA,
          byteLength: 10,
          mediaType: "text/html",
          status: "published",
        },
      },
      capturedAt: 1,
    } as const;

    function canvasArtifact(): ArtifactProjection {
      return artifact({
        id: "board",
        kind: "canvas",
        folderName: "board",
        head: CANVAS_HEAD,
      });
    }

    it("never mounts a SandboxFrame, and a browser is sent to the apps", () => {
      setArtifacts([canvasArtifact()]);

      render(tile("board"));

      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
      expect(screen.queryByTestId("canvas-surface")).toBeNull();
      expect(mocks.surfaceProps).toEqual([]);
      expect(
        screen.getByText("Open this canvas in the desktop or mobile app."),
      ).toBeTruthy();
    });

    it.each([
      { device: "a computer", handheld: false },
      { device: "a phone or tablet", handheld: true },
    ])(
      "opens the canvas on the website on $device, view-only if handheld",
      ({ handheld }) => {
        setWebApp(true);
        mocks.handheld = handheld;
        setArtifacts([canvasArtifact()]);

        render(
          <RunnerHostContext.Provider value={runnerHost()}>
            {tile("board")}
          </RunnerHostContext.Provider>,
        );

        expect(screen.getByTestId("canvas-surface")).toBeTruthy();
        expect(mocks.surfaceProps.at(-1)).toMatchObject({
          artifactId: "board",
          viewOnly: handheld,
        });
      },
    );

    it("sends a website with nowhere to serve boards from to the apps", () => {
      setWebApp(true);
      setArtifacts([canvasArtifact()]);

      render(
        <RunnerHostContext.Provider
          value={Object.assign(runnerHost(), { sandboxArtifacts: null })}
        >
          {tile("board")}
        </RunnerHostContext.Provider>,
      );

      expect(mocks.surfaceProps).toEqual([]);
      expect(
        screen.getByText("Open this canvas in the desktop or mobile app."),
      ).toBeTruthy();
    });

    it("opens the canvas view-only in the mobile app", () => {
      mocks.mobile = true;
      setArtifacts([canvasArtifact()]);

      render(tile("board"));

      expect(screen.getByTestId("canvas-surface")).toBeTruthy();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
      expect(
        screen.queryByText("Open this canvas in the desktop or mobile app."),
      ).toBeNull();
      expect(mocks.surfaceProps.at(-1)).toMatchObject({
        artifactId: "board",
        viewOnly: true,
      });
    });
  });

  // The lease is what makes the host run the epic's file work while the
  // artifact is on screen (capture of the folder, materialisation of a
  // collaborator's head); a chat-only task runs none of it.
  it("holds the artifact body lease for an html artifact and none for a file artifact", () => {
    setArtifacts([
      artifact({
        id: "page",
        kind: "html",
        folderName: "page",
        title: "Page",
        head: { files: {}, capturedAt: 0 },
      }),
      artifact({
        id: "logo",
        kind: "file",
        folderName: "",
        layout: "file",
        relativePath: "logo.png",
        title: "Logo",
        object: {
          sha256: SHA,
          byteLength: 2048,
          mediaType: "image/png",
          status: "published",
        },
      }),
    ]);

    render(tile("page"));
    expect(mocks.bodyLeases).toContain("page");
    cleanup();

    mocks.bodyLeases = [];
    render(tile("logo"));
    expect(mocks.bodyLeases).toEqual([]);
  });

  it("shows the plain summary card, not the viewer, for a file artifact whose object has not been captured yet", () => {
    setArtifacts([
      artifact({
        id: "logo",
        kind: "file",
        folderName: "",
        layout: "file",
        relativePath: "logo.png",
        title: "Logo",
      }),
    ]);

    render(tile("logo"));

    expect(screen.queryByTestId("file-viewer")).toBeNull();
    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
    expect(screen.getByText("Logo")).toBeTruthy();
    expect(screen.getByText("File")).toBeTruthy();
  });

  it("keeps the sandbox source's resolver and read span stable across an unrelated artifact's rename", () => {
    const page = artifact({
      id: "page",
      kind: "html",
      folderName: "report",
      head: {
        files: {
          "index.html": {
            sha256: SHA,
            byteLength: 10,
            mediaType: "text/html",
            status: "published",
          },
        },
        capturedAt: 1,
      },
    });
    const spec = artifact({
      id: "spec-1",
      kind: "spec",
      folderName: "spec-1",
      title: "Before",
    });
    setArtifacts([page, spec]);

    const view = render(tile("page"));
    const first = mocks.sandboxProps.at(-1)?.source;
    expect(first).toBeDefined();

    // Only the unrelated sibling changes identity, exactly as the real
    // projector's per-entry identity contract promises; `page` itself is the
    // SAME reference, as it would be for a real sibling rename.
    setArtifacts([page, { ...spec, title: "After" }]);
    view.rerender(tile("page"));

    const second = mocks.sandboxProps.at(-1)?.source;
    expect(second).toBeDefined();
    expect(second?.kind).toBe("artifact");
    expect(first?.kind).toBe("artifact");
    if (first?.kind === "artifact" && second?.kind === "artifact") {
      expect(second.resolveOutsideReference).toBe(
        first.resolveOutsideReference,
      );
      expect(second.readSpan).toBe(first.readSpan);
      expect(second.manifest).toBe(first.manifest);
      expect(second.treePath).toBe(first.treePath);
      expect(second.entryPath).toBe(first.entryPath);
    }
  });

  it("routes a file artifact to the file viewer under its file name, on the tab's host", () => {
    setArtifacts([
      artifact({
        id: "photo",
        kind: "file",
        folderName: "photo.png",
        object: {
          sha256: SHA,
          byteLength: 3,
          mediaType: "image/png",
          status: "published",
        },
      }),
    ]);

    render(tile("photo"));

    expect(screen.getByTestId("file-viewer")).toBeTruthy();
    expect(mocks.fileViewerProps.at(-1)).toEqual({
      epicId: EPIC_ID,
      hostId: "host-1",
      name: "photo.png",
      sha256: SHA,
    });
  });

  it("passes the relativePath basename (with extension) to the file viewer when folderName is only the stem", () => {
    setArtifacts([
      artifact({
        id: "deck",
        kind: "file",
        layout: "file",
        folderName: "traycer-seed-deck",
        relativePath: "decks/traycer-seed-deck.pptx",
        object: {
          sha256: SHA,
          byteLength: 1024,
          mediaType: "application/octet-stream",
          status: "published",
        },
      }),
    ]);

    render(tile("deck"));

    expect(mocks.fileViewerProps.at(-1)).toEqual({
      epicId: EPIC_ID,
      hostId: "host-1",
      name: "traycer-seed-deck.pptx",
      sha256: SHA,
    });
  });

  it("gives a file artifact whose bytes changed a fresh viewer instead of repainting the old file", () => {
    const refreshed = "b".repeat(64);
    const file = (sha256: string) =>
      artifact({
        id: "photo",
        kind: "file",
        folderName: "photo.png",
        object: {
          sha256,
          byteLength: 3,
          mediaType: "image/png",
          status: "published",
        },
      });
    setArtifacts([file(SHA)]);
    const view = render(tile("photo"));

    setArtifacts([file(refreshed)]);
    view.rerender(tile("photo"));

    expect(mocks.fileViewerMounts).toEqual([SHA, refreshed]);
  });

  it("keeps the same viewer instance when only the object's status moves from queued to published", () => {
    const file = (status: "queued" | "published") =>
      artifact({
        id: "photo",
        kind: "file",
        folderName: "photo.png",
        object: { sha256: SHA, byteLength: 3, mediaType: "image/png", status },
      });
    setArtifacts([file("queued")]);
    const view = render(tile("photo"));

    setArtifacts([file("published")]);
    view.rerender(tile("photo"));

    expect(mocks.fileViewerMounts).toEqual([SHA]);
  });

  describe("version chip and comments", () => {
    function historyVersion(
      versionNumber: number,
      selection: HtmlArtifactVersionSelection,
    ): HtmlArtifactVersion {
      return {
        id: String(versionNumber).repeat(64),
        versionNumber,
        entryPath: selection.entryPath,
        manifest: selection.manifest,
      };
    }

    function pinOf(
      capturedAt: number,
      sha256: string,
    ): HtmlArtifactVersionSelection {
      return {
        manifest: {
          files: {
            "index.html": {
              sha256,
              byteLength: 10,
              mediaType: "text/html",
            },
          },
          capturedAt,
        },
        entryPath: "index.html",
      };
    }

    function htmlPage(capturedAt: number, sha256: string): ArtifactProjection {
      return artifact({
        id: "page",
        kind: "html",
        folderName: "report",
        title: "Report",
        layout: "folder",
        head: {
          files: {
            "index.html": {
              sha256,
              byteLength: 10,
              mediaType: "text/html",
              status: "published",
            },
          },
          capturedAt,
        },
      });
    }

    function versionChip(): HTMLElement {
      return screen.getByRole("button", { name: /HTML version history/ });
    }

    function commentsButton(): HTMLElement {
      return screen.getByRole("button", { name: "Comments" });
    }

    function textOf(element: Element): string {
      return String(element.textContent);
    }

    function servedManifest(): unknown {
      const source = mocks.sandboxProps.at(-1)?.source;
      if (source?.kind !== "artifact")
        throw new Error("Expected an artifact source.");
      return source.manifest;
    }

    function setHistory(
      versions: readonly HtmlArtifactVersion[],
      currentVersionNumber: number,
    ): void {
      mocks.versionPage = {
        versions: [...versions],
        nextCursor: null,
        currentVersionNumber,
      };
    }

    it("shows an older pin as vN of M, warning-tinted, with comments unavailable", async () => {
      const older = pinOf(1, PAST_SHA);
      const live = pinOf(2, SHA);
      setHistory([historyVersion(2, live), historyVersion(1, older)], 2);
      setArtifacts([htmlPage(2, SHA)]);

      render(tileTree(node("page", older), VIEW_TAB_ID));

      const chip = versionChip();
      expect(chip.textContent).toBe("v1 of 2");
      expect(chip.getAttribute("data-variant")).toBe("warning-ghost");
      expect(commentsButton().hasAttribute("disabled")).toBe(true);

      await userEvent.hover(commentsButton().parentElement ?? commentsButton());
      expect(
        await screen.findByText("Comments are on the latest version"),
      ).toBeTruthy();
    });

    it("reads a pin identical to the live head as Latest, with comments enabled and the current version listed once", async () => {
      const live = pinOf(2, SHA);
      setHistory([historyVersion(1, live)], 1);
      setArtifacts([htmlPage(2, SHA)]);

      render(tileTree(node("page", live), VIEW_TAB_ID));

      const chip = versionChip();
      expect(chip.textContent).toBe("Latest");
      expect(chip.getAttribute("data-variant")).toBe("ghost");
      expect(commentsButton().hasAttribute("disabled")).toBe(false);
      expect(commentsButton().getAttribute("aria-pressed")).toBe("false");

      await userEvent.click(chip);
      const rows = screen.getAllByRole("menuitemradio");
      expect(rows.filter((row) => /Latest/.test(textOf(row)))).toHaveLength(1);
      expect(rows.filter((row) => /Version 1/.test(textOf(row)))).toHaveLength(
        1,
      );
      expect(rows[0].getAttribute("aria-checked")).toBe("true");
    });

    it("stays on Latest and serves a later save when the tile has no pin", () => {
      const first = htmlPage(1, SHA);
      setHistory([historyVersion(1, pinOf(1, SHA))], 1);
      setArtifacts([first]);

      const view = render(tileTree(node("page", undefined), VIEW_TAB_ID));
      expect(versionChip().textContent).toBe("Latest");
      expect(servedManifest()).toBe(first.head);

      const second = htmlPage(2, PAST_SHA);
      setHistory([historyVersion(2, pinOf(2, PAST_SHA))], 2);
      setArtifacts([second]);
      view.rerender(tileTree(node("page", undefined), VIEW_TAB_ID));

      expect(versionChip().textContent).toBe("Latest");
      expect(versionChip().getAttribute("data-variant")).toBe("ghost");
      expect(servedManifest()).toBe(second.head);
      expect(commentsButton().hasAttribute("disabled")).toBe(false);
    });
  });
});
