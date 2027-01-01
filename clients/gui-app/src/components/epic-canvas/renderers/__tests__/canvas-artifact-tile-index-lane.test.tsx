import { useAuthStore } from "@/stores/auth/auth-store";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { localHostCredential } from "@/lib/host/test-support/local-host-credential";
/**
 * The real `ObjectArtifactTile` with a canvas on a task read through the
 * index lane: its boards come from the content pin's head, mounted at the
 * folder the answer's own row places the canvas at, and read through the task
 * session's requester. The canvas editor is replaced by a recorder of what it
 * is given (`sourceForBoard`, `boardFiles`, `boardByteLengths`) and of its
 * mounts; the layout is the task's records session, as on any task, and is
 * opened only for a canvas the app draws.
 */
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useContext, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { markerOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { EpicIndexContentRefs } from "@traycer/protocol/host/epic/index-subscribe";
import type { HostRpcRegistry } from "@/lib/host";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { CanvasShareButtonContext } from "@/components/canvas-artifact/canvas-surface-context";
import { RecordsCanvasLayoutStore } from "@/components/canvas-artifact/records-canvas-layout-store";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  ArtifactServer,
  type ArtifactReadSpanResult,
  type ArtifactServeResult,
} from "@/lib/sandbox/artifact-serving/artifact-server";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import {
  DOCUMENT_OPTIONS,
  confirmedHead,
  holdReadsOf,
  localHead,
  payloads,
  placed,
  resetSessionReads,
  sessionReads,
  sessionRequester,
} from "./index-lane-session-reads";
import { createSavedRecords, savedArtifact } from "./saved-records";

const EPIC_ID = "epic-canvas-tile";
const TAB_ID = "tab-canvas-tile";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const MARKER_A = "traycer-board-a";
const BOARD_A = new TextEncoder().encode(
  `<html><body>${MARKER_A}</body></html>`,
);
const BOARD_B = new TextEncoder().encode("<html><body>board b</body></html>");
const BOARD_C = new TextEncoder().encode("<html><body>board c</body></html>");
const A_PATH = "boards/a.html";
const B_PATH = "boards/b.html";
const FIRST_BOARD_BYTES = Array.from(BOARD_A.slice(0, 8));
const SIGNAL = new AbortController().signal;

interface EditorProps {
  readonly sourceForBoard: (path: string) => SandboxSource | null;
  readonly boardFiles: ReadonlySet<string> | null;
  readonly boardByteLengths: Readonly<Record<string, number>> | null;
}

const mocks = vi.hoisted(() => ({
  editorProps: [] as EditorProps[],
  editorMounts: 0,
  editorUnmounts: 0,
  // What the app draws a canvas as; `null` is a shell that cannot.
  runnerHost: null as { readonly menu: { readonly platform: string } } | null,
  leases: [] as Array<string | null>,
  /** The `[epicId, artifactId]` each canvas layout was asked for. */
  layoutOpens: [] as Array<readonly [string, string]>,
  layoutStore: null as RecordsCanvasLayoutStore | null,
  tabHostReads: [] as unknown[],
  sessionClient: null as HostClient<HostRpcRegistry> | null,
  shareOffered: false,
}));

// Whether the host offers sharing; how it is asked is the Share action's own.
vi.mock(
  "@/hooks/epic/use-epic-artifact-share-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-artifact-share-query")
    >()),
    useArtifactShareOffer: () => ({
      offered: mocks.shareOffered,
      reason: null,
    }),
  }),
);

vi.mock("@/components/canvas-artifact/canvas-artifact-editor", () => ({
  CanvasArtifactEditor: (props: EditorProps) => {
    mocks.editorProps.push(props);
    useEffect(() => {
      mocks.editorMounts += 1;
      return () => {
        mocks.editorUnmounts += 1;
      };
    }, []);
    return (
      <div data-testid="canvas-editor">
        {useContext(CanvasShareButtonContext)}
      </div>
    );
  },
}));
vi.mock(
  "@/components/canvas-artifact/use-canvas-layout",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/canvas-artifact/use-canvas-layout")
    >()),
    useRecordsCanvasLayout: (epicId: string, artifactId: string) => {
      mocks.layoutOpens.push([epicId, artifactId]);
      return mocks.layoutStore === null
        ? null
        : { store: mocks.layoutStore, failure: null };
    },
  }),
);
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicArtifactBodyLease: (artifactId: string | null) => {
    mocks.leases.push(artifactId);
  },
  useEpicCommentRoomAvailability: () => ({ kind: "checking" as const }),
}));
vi.mock("@/providers/use-runner-host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers/use-runner-host")>()),
  useRunnerHostOrNull: () => mocks.runnerHost,
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    requestWithSignal: (...args: unknown[]) => {
      mocks.tabHostReads.push(args);
      return Promise.resolve({ kind: "unavailable", reason: "missing" });
    },
  }),
}));
// The lane rig's own boundaries.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.sessionClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

const DESKTOP = { menu: { platform: "darwin" } };

const CANVAS: EpicArtifactRef = {
  id: "board",
  instanceId: "instance-board",
  type: "canvas",
  name: "Flow",
  hostId: "host-tile",
};

const HEAD_ONE = { [A_PATH]: SHA_A, [B_PATH]: SHA_B };

let rig: IndexLaneRig;

/** The canvas inside a plan, in a plain folder: `plan/designs/flow`. */
const AT_DESIGNS = { parentId: "plan", relativePath: "designs/flow" };
const AT_OTHER = { parentId: "plan", relativePath: "other/flow" };

function placement(
  content: EpicIndexContentRefs | null,
  at: { readonly parentId: string; readonly relativePath: string },
): FakeIndexEntry[] {
  return [
    placed(
      {
        id: "plan",
        kind: "spec",
        folderName: "plan",
        layout: "folder",
        relativePath: null,
        parentId: null,
      },
      null,
    ),
    placed(
      {
        id: "board",
        kind: "canvas",
        folderName: "flow",
        layout: "folder",
        relativePath: at.relativePath,
        parentId: at.parentId,
      },
      content,
    ),
  ];
}

/** The same placement, answered as another kind of artifact under the same id. */
function placementAs(
  kind: "html",
  content: EpicIndexContentRefs | null,
): FakeIndexEntry[] {
  const [plan] = placement(null, AT_DESIGNS);
  return [
    plan,
    placed(
      {
        id: "board",
        kind,
        folderName: "flow",
        layout: "folder",
        relativePath: AT_DESIGNS.relativePath,
        parentId: AT_DESIGNS.parentId,
      },
      content,
    ),
  ];
}

/** The grades the client pinned `artifactId` at, in the order it asked. */
function pinGradesOf(artifactId: string): string[] {
  return rig.lane.session.sentFrames.flatMap((frame) =>
    frame.kind === "pin"
      ? frame.pins
          .filter((pin) => pin.artifactId === artifactId)
          .map((pin) => pin.grade)
      : [],
  );
}

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function mountCanvas(): void {
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <rig.Wrapper>
        <WhenSessionOpen>
          <TabHostContext.Provider value="host-tile">
            <ObjectArtifactTile node={CANVAS} epicId={EPIC_ID} />
          </TabHostContext.Provider>
        </WhenSessionOpen>
      </rig.Wrapper>
    </RunnerHostProvider>,
  );
}

type ArtifactSource = Extract<SandboxSource, { kind: "artifact" }>;

function latestEditor(): EditorProps {
  const props = mocks.editorProps.at(-1);
  if (props === undefined) throw new Error("No canvas editor was drawn.");
  return props;
}

/** The source the editor would hand a board's frame now. */
function boardSource(path: string): ArtifactSource {
  const source = latestEditor().sourceForBoard(path);
  if (source?.kind !== "artifact")
    throw new Error("Expected an artifact source.");
  return source;
}

/** Mounts the canvas at `plan/designs/flow` with `files` shown, and waits for its editor. */
async function showBoards(): Promise<ArtifactSource> {
  rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), AT_DESIGNS));
  mountCanvas();
  await screen.findByTestId("canvas-editor");
  return boardSource(A_PATH);
}

function read(source: ArtifactSource, sha256: string) {
  return source.readSpan(sha256, 0, 8, new AbortController().signal);
}

/** The bytes a read delivered; a read that delivered none is an error. */
function deliveredBytes(result: ArtifactReadSpanResult): number[] {
  if (!("bytes" in result)) throw new Error(`read ${result.unavailable}`);
  return Array.from(result.bytes);
}

function serverOf(source: ArtifactSource): ArtifactServer {
  return new ArtifactServer({
    treePath: source.treePath,
    manifest: source.manifest,
    readSpan: source.readSpan,
    document: DOCUMENT_OPTIONS,
    resolveOutsideReference: source.resolveOutsideReference,
  });
}

function entryRequestOf(source: ArtifactSource) {
  return {
    path: `${source.treePath}/${source.entryPath}`,
    offset: 0,
    length: 1024 * 1024,
    signal: new AbortController().signal,
  };
}

function textOf(result: ArtifactServeResult): string {
  return result.kind === "bytes" ? new TextDecoder().decode(result.bytes) : "";
}

function readsOf(sha256: string) {
  return sessionReads.filter((r) => r.sha256 === sha256);
}

function pinCoverage(): string | null {
  const session = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  if (session === null) throw new Error("No index session.");
  const view = readArtifactPin(session, "board", "content");
  return view.state === "live" ? (view.content?.coverage ?? null) : null;
}

/** The transport recovers, the index confirms, and the re-pin answer waits for `flush()`. */
function holdPinPending(): void {
  rig.lane.mode = "queued";
  act(() => {
    rig.lane.session.drop();
    rig.lane.session.connect();
  });
  const session = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  if (session === null) throw new Error("No index session.");
  expect(readArtifactPin(session, "board", "content").state).toBe("pending");
}

/** The index names no path outside the canvas. */
function answerNoOutsidePath(): void {
  rig.questions.answer("resolvePaths", (request) => ({
    kind: "answer",
    paths: request.paths.map((path) => ({
      path,
      resolved: { result: "notFound" },
    })),
  }));
}

describe("<ObjectArtifactTile /> with a canvas on a task read through the index lane", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mocks.editorProps = [];
    mocks.editorMounts = 0;
    mocks.editorUnmounts = 0;
    mocks.runnerHost = DESKTOP;
    mocks.leases = [];
    mocks.layoutOpens = [];
    mocks.layoutStore = new RecordsCanvasLayoutStore(EPIC_ID, "board");
    mocks.tabHostReads = [];
    mocks.shareOffered = false;
    resetSessionReads();
    payloads.set(SHA_A, BOARD_A);
    payloads.set(SHA_B, BOARD_B);
    payloads.set(SHA_C, BOARD_C);
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    mocks.sessionClient = sessionRequester(
      rig.questions.hostClient,
      sessionReads,
    );
    setTestEpicSessionHostClientResolver(() => mocks.sessionClient);
  });

  afterEach(() => {
    cleanup();
    mocks.layoutStore?.dispose();
    mocks.layoutStore = null;
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    disposeIndexLaneRig();
    mocks.sessionClient = null;
  });

  it("keeps one mounted editor from the task's saved records to its index", async () => {
    rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), AT_DESIGNS));
    const saved = createSavedRecords({
      ...savedArtifact("canvas", HEAD_ONE),
      id: CANVAS.id,
    });
    render(
      <rig.Wrapper>
        <WhenSessionOpen>
          <TabHostContext.Provider value="host-tile">
            <saved.OpensOnSavedRecords>
              <ObjectArtifactTile node={CANVAS} epicId={EPIC_ID} />
            </saved.OpensOnSavedRecords>
          </TabHostContext.Provider>
        </WhenSessionOpen>
      </rig.Wrapper>,
    );
    await screen.findByTestId("canvas-editor");
    expect(boardSource(A_PATH).treePath).toBe("report");

    rig.lane.mode = "queued";
    act(() => saved.attachIndex());
    expect(boardSource(A_PATH).treePath).toBe("report");
    act(() => {
      rig.lane.mode = "sync";
      rig.lane.flush();
    });

    await waitFor(() =>
      expect(boardSource(A_PATH).treePath).toBe("plan/designs/flow"),
    );
    expect(mocks.editorMounts).toBe(1);
    expect(mocks.editorUnmounts).toBe(0);
  });

  it("offers sign-in while a named canvas has no boards to show", async () => {
    const computer = localHostCredential(mockLocalHostEntry.hostId);
    rig.lane.upsert(placement(null, AT_DESIGNS));
    mountCanvas();
    await screen.findByText("Its content can't be shown here yet.");
    computer.report("needs-reauth", false);
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(screen.getByText("board")).toBeTruthy();
    computer.report("active", false);
    expect(
      screen.getByText("Its content can't be shown here yet."),
    ).toBeTruthy();
  });

  it("offers sign-in after the boards arrive while the task still owes the layout", async () => {
    const computer = localHostCredential(mockLocalHostEntry.hostId);
    mocks.layoutStore?.dispose();
    mocks.layoutStore = null;
    rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), AT_DESIGNS));
    mountCanvas();
    await screen.findByText("Opening canvas…");
    computer.report("needs-reauth", false);
    expect(
      screen.getByText("Sign in again to open this document."),
    ).toBeTruthy();
    computer.report("active", false);
    expect(screen.getByText("Opening canvas…")).toBeTruthy();
  });

  it("names a canvas whose first answer has no content and draws nothing, then draws its boards from the head the index confirms, read through the session", async () => {
    rig.lane.upsert(placement(null, AT_DESIGNS));
    mountCanvas();

    expect(
      await screen.findByText("Its content can't be shown here yet."),
    ).toBeTruthy();
    expect(screen.getByText("board")).toBeTruthy();
    expect(mocks.editorMounts).toBe(0);
    expect(sessionReads).toEqual([]);
    expect(mocks.tabHostReads).toEqual([]);
    expect(mocks.layoutOpens).toEqual([]);

    act(() => {
      rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), AT_DESIGNS));
    });
    await screen.findByTestId("canvas-editor");

    expect(mocks.editorMounts).toBe(1);
    expect(mocks.layoutOpens.at(-1)).toEqual([EPIC_ID, "board"]);
    const editor = latestEditor();
    expect(editor.boardFiles).toEqual(new Set([A_PATH, B_PATH]));
    expect(editor.boardByteLengths).toEqual({
      [A_PATH]: BOARD_A.length,
      [B_PATH]: BOARD_B.length,
    });
    const source = boardSource(A_PATH);
    expect(source.canvas).toBe(true);
    expect([source.treePath, source.entryPath]).toEqual([
      "plan/designs/flow",
      A_PATH,
    ]);
    expect(source.manifest.files[A_PATH]).toEqual({
      sha256: SHA_A,
      byteLength: BOARD_A.length,
      mediaType: "text/html",
    });
    expect(
      textOf(await serverOf(source).serve(entryRequestOf(source))),
    ).toContain(MARKER_A);
    expect(readsOf(SHA_A)).toHaveLength(1);
    expect(mocks.tabHostReads).toEqual([]);
  });

  it("hands the canvas's controls the tile's Share button once sharing is offered", async () => {
    mocks.shareOffered = true;
    await showBoards();

    expect(
      within(screen.getByTestId("canvas-editor")).getByRole("button", {
        name: "Share",
      }),
    ).toBeTruthy();
  });

  describe("a board shown through a gap", () => {
    it("keeps its editor, its source and what it read through the gap, and reaches outside only while the pin answers live", async () => {
      const first = await showBoards();
      answerNoOutsidePath();
      expect(deliveredBytes(await read(first, SHA_A))).toEqual(
        FIRST_BOARD_BYTES,
      );
      expect(readsOf(SHA_A)).toHaveLength(1);

      holdPinPending();

      const gap = boardSource(A_PATH);
      expect(mocks.editorMounts).toBe(1);
      expect(gap.manifest).toBe(first.manifest);
      expect(gap.treePath).toBe(first.treePath);
      expect(gap.readSpan).toBe(first.readSpan);
      expect(gap.resolveOutsideReference).toBe(first.resolveOutsideReference);
      expect(deliveredBytes(await read(gap, SHA_A))).toEqual(FIRST_BOARD_BYTES);
      expect(readsOf(SHA_A)).toHaveLength(1);
      expect(await gap.resolveOutsideReference("outside.bin", SIGNAL)).toBe(
        "unavailable",
      );
      expect(rig.questions.requests("resolvePaths")).toEqual([]);

      act(() => {
        rig.lane.flush();
      });

      expect(mocks.editorMounts).toBe(1);
      expect(boardSource(A_PATH).readSpan).toBe(first.readSpan);
      expect(
        await boardSource(A_PATH).resolveOutsideReference(
          "outside.bin",
          SIGNAL,
        ),
      ).not.toBe("unavailable");
      expect(rig.questions.requests("resolvePaths")).toEqual([
        { epicId: EPIC_ID, paths: ["outside.bin"] },
      ]);
    });

    it("keeps the same source through an unavailable answer that moves nothing", async () => {
      const first = await showBoards();

      act(() => {
        rig.lane.upsert(placement(null, AT_DESIGNS));
      });
      expect(pinCoverage()).toBe("unavailable");

      const kept = boardSource(A_PATH);
      expect(mocks.editorMounts).toBe(1);
      expect(kept.manifest).toBe(first.manifest);
      expect(kept.readSpan).toBe(first.readSpan);
      expect(kept.resolveOutsideReference).toBe(first.resolveOutsideReference);
    });

    it("keeps the folder it was shown at through an unavailable answer that moves it, and moves it with the next confirmed head", async () => {
      const first = await showBoards();

      act(() => {
        rig.lane.upsert(placement(null, AT_OTHER));
      });
      expect(pinCoverage()).toBe("unavailable");
      expect(boardSource(A_PATH).treePath).toBe("plan/designs/flow");

      act(() => {
        rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), AT_OTHER));
      });

      expect(boardSource(A_PATH).treePath).toBe("plan/other/flow");
      expect(boardSource(A_PATH).manifest).toBe(first.manifest);
      expect(mocks.editorMounts).toBe(1);
    });

    it("sends the read of a board never loaded only once the live answer arrives", async () => {
      const first = await showBoards();
      holdPinPending();

      const waiting = read(boardSource(B_PATH), SHA_B);

      expect(readsOf(SHA_B)).toEqual([]);
      act(() => {
        rig.lane.flush();
      });
      expect(deliveredBytes(await waiting)).toEqual(
        Array.from(BOARD_B.slice(0, 8)),
      );
      expect(readsOf(SHA_B)).toHaveLength(1);
      expect(boardSource(A_PATH).readSpan).toBe(first.readSpan);
    });
  });

  describe("a read in flight when the head is replaced", () => {
    it("ends a late reply of an object the new head no longer names unavailable, and serves it from the byte cache no more", async () => {
      const first = await showBoards();
      const held = holdReadsOf(SHA_A);
      const late = read(first, SHA_A);
      await held.received;

      act(() => {
        rig.lane.upsert(
          placement(confirmedHead({ [B_PATH]: SHA_B }, 2), AT_DESIGNS),
        );
      });
      held.open();

      expect(await late).toEqual({ unavailable: "failed" });
      expect("bytes" in (await read(first, SHA_A))).toBe(false);
      expect(readsOf(SHA_A)).toHaveLength(1);
    });

    it("delivers a late reply of an object the new head still names", async () => {
      const first = await showBoards();
      const held = holdReadsOf(SHA_B);
      const late = read(first, SHA_B);
      await held.received;

      act(() => {
        rig.lane.upsert(
          placement(confirmedHead({ [B_PATH]: SHA_B }, 2), AT_DESIGNS),
        );
      });
      held.open();

      expect(deliveredBytes(await late)).toEqual(
        Array.from(BOARD_B.slice(0, 8)),
      );
    });

    it("hands out no bytes of a held read and reads under a new reader when the authority changes with the same head", async () => {
      const first = await showBoards();
      const held = holdReadsOf(SHA_A);
      const late = read(first, SHA_A);
      await held.received;

      act(() => {
        rig.lane.changeAuthorityEpoch("epoch-2");
        rig.serveCurrentEpoch();
      });
      held.open();

      expect(await late).toEqual({ unavailable: "failed" });
      const next = boardSource(A_PATH);
      expect(next.readSpan).not.toBe(first.readSpan);
      expect(deliveredBytes(await read(next, SHA_A))).toEqual(
        FIRST_BOARD_BYTES,
      );
      expect(readsOf(SHA_A)).toHaveLength(2);
    });

    it("keeps its boards when another authority first answers without content, then reads them through that one", async () => {
      const first = await showBoards();
      const editor = screen.getByTestId("canvas-editor");
      act(() => {
        rig.lane.upsert(placement(null, AT_DESIGNS));
      });
      expect(screen.queryByTestId("canvas-editor")).not.toBeNull();

      await act(async () => {
        rig.lane.changeAuthorityEpoch("epoch-2");
        rig.serveCurrentEpoch();
        await Promise.resolve();
      });
      expect(screen.getByTestId("canvas-editor")).toBe(editor);

      act(() => {
        rig.lane.upsert(
          placement(
            confirmedHead({ [A_PATH]: SHA_A, [B_PATH]: SHA_B }, 2),
            AT_DESIGNS,
          ),
        );
      });
      expect(screen.getByTestId("canvas-editor")).toBe(editor);
      const next = boardSource(A_PATH);
      expect(next.readSpan).not.toBe(first.readSpan);
      expect(deliveredBytes(await read(next, SHA_A))).toEqual(
        FIRST_BOARD_BYTES,
      );
    });
  });

  describe("a board kept in the byte cache", () => {
    it.each([
      [
        "the pin answers a head that no longer names it",
        () =>
          rig.lane.upsert(
            placement(confirmedHead({ [B_PATH]: SHA_B }, 2), AT_DESIGNS),
          ),
      ],
      [
        "the authority epoch changes with the same head",
        () => {
          rig.lane.changeAuthorityEpoch("epoch-2");
          rig.serveCurrentEpoch();
        },
      ],
    ] as const)(
      "is handed out no more once %s, with no read to refuse it",
      async (_name, retire) => {
        const source = await showBoards();
        const warmed = await serverOf(source).serve(entryRequestOf(source));
        expect(textOf(warmed)).toContain(MARKER_A);
        expect(warmed.isCurrent?.()).toBe(true);
        // A board's image or text reads through `readSpan` with no server in
        // between, under a key of its own: warm that one too.
        expect(deliveredBytes(await read(source, SHA_A))).toEqual(
          FIRST_BOARD_BYTES,
        );
        expect(readsOf(SHA_A)).toHaveLength(2);

        act(() => {
          retire();
        });

        expect(warmed.isCurrent?.()).toBe(false);
        expect(
          textOf(await serverOf(source).serve(entryRequestOf(source))),
        ).not.toContain(MARKER_A);
        expect("bytes" in (await read(source, SHA_A))).toBe(false);
        expect(readsOf(SHA_A)).toHaveLength(2);
      },
    );
  });

  it.each([
    ["deleted", () => rig.lane.remove([markerOf("board")])],
    ["unknown", () => rig.lane.forget(["board"])],
  ] as const)(
    "says the artifact is unavailable and takes the editor down once it is %s",
    async (_name, close) => {
      await showBoards();

      act(() => {
        close();
      });

      expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
      expect(screen.queryByTestId("canvas-editor")).toBeNull();
      expect(mocks.editorUnmounts).toBe(1);
    },
  );

  describe("within one authority", () => {
    it("keeps its editor and its source through confirmed, local with the same files, and confirmed again, and follows a local head with other files", async () => {
      const first = await showBoards();

      act(() => {
        rig.lane.setLocalContent("board", localHead(HEAD_ONE));
      });
      expect(pinCoverage()).toBe("local");
      const local = boardSource(A_PATH);
      expect(local.manifest).toBe(first.manifest);
      expect(local.readSpan).toBe(first.readSpan);
      expect(latestEditor().boardFiles).toEqual(new Set([A_PATH, B_PATH]));

      act(() => {
        rig.lane.setLocalContent("board", null);
      });
      expect(pinCoverage()).toBe("confirmed");
      expect(boardSource(A_PATH).manifest).toBe(first.manifest);

      act(() => {
        rig.lane.setLocalContent(
          "board",
          localHead({ "boards/c.html": SHA_C }),
        );
      });

      expect(latestEditor().boardFiles).toEqual(new Set(["boards/c.html"]));
      expect(mocks.editorMounts).toBe(1);
    });
  });

  describe("the lease on the canvas's body", () => {
    it("is held by nobody while the content is unavailable, nor once the boards are drawn: the layout comes from the task's records session", async () => {
      rig.lane.upsert(placement(null, AT_DESIGNS));
      mountCanvas();
      await screen.findByText("Its content can't be shown here yet.");

      expect(mocks.editorMounts).toBe(0);
      expect(mocks.leases.filter((id) => id !== null)).toEqual([]);

      act(() => {
        rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), AT_DESIGNS));
      });
      await screen.findByTestId("canvas-editor");

      expect(mocks.leases.filter((id) => id !== null)).toEqual([]);
    });

    it("is held by nobody outside the desktop and mobile apps, which say where to open the canvas", async () => {
      mocks.runnerHost = null;
      rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), AT_DESIGNS));
      mountCanvas();

      expect(
        await screen.findByText(
          "Open this canvas in the desktop or mobile app.",
        ),
      ).toBeTruthy();
      expect(mocks.leases.filter((id) => id !== null)).toEqual([]);
      expect(mocks.editorMounts).toBe(0);
      expect(mocks.layoutOpens).toEqual([]);
    });
  });
  describe("an artifact replaced under the same id by another kind", () => {
    it("says it is unavailable and takes the editor down, drawing no board from the new head", async () => {
      await showBoards();
      const drawn = mocks.editorProps.length;

      act(() => {
        rig.lane.upsert(
          placementAs("html", confirmedHead({ "index.html": SHA_A }, 2)),
        );
      });

      expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
      expect(screen.queryByTestId("canvas-editor")).toBeNull();
      expect(mocks.editorUnmounts).toBe(1);
      expect(
        mocks.editorProps
          .slice(drawn)
          .filter((props) => props.boardFiles?.has("index.html") === true),
      ).toEqual([]);
      expect(mocks.leases.filter((id) => id !== null)).toEqual([]);
    });

    it("draws no editor and holds no lease when the first answer is already another kind", async () => {
      rig.lane.upsert(
        placementAs("html", confirmedHead({ "index.html": SHA_A }, 1)),
      );
      mountCanvas();

      expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
      expect(mocks.editorMounts).toBe(0);
      expect(mocks.leases.filter((id) => id !== null)).toEqual([]);
    });

    it("draws no board from an html head the pin retains when the id is then answered as a canvas without content", async () => {
      rig.lane.upsert(
        placementAs("html", confirmedHead({ "index.html": SHA_A }, 1)),
      );
      mountCanvas();
      await screen.findByText("Artifact unavailable.");

      act(() => {
        rig.lane.upsert(placement(null, AT_DESIGNS));
      });

      expect(
        await screen.findByText("Its content can't be shown here yet."),
      ).toBeTruthy();
      expect(screen.getByText("board")).toBeTruthy();
      expect(mocks.editorMounts).toBe(0);
      expect(mocks.editorProps).toEqual([]);
    });
  });

  describe("a canvas replaced under the same id by another canvas", () => {
    /** The same placement, answered as a canvas created at another time. */
    function replacement(content: EpicIndexContentRefs | null) {
      const [plan, board] = placement(content, AT_DESIGNS);
      return [
        plan,
        { ...board, artifact: { ...board.artifact, createdAt: 2 } },
      ];
    }

    it("inherits nothing of the old head: it names its own content as unavailable, and a read held across the replacement is cancelled with the editor", async () => {
      const first = await showBoards();
      const held = holdReadsOf(SHA_A);
      const late = read(first, SHA_A).then(
        () => null,
        (error: unknown) => error,
      );
      await held.received;

      act(() => {
        rig.lane.upsert(replacement(null));
      });
      held.open();

      expect(
        await screen.findByText("Its content can't be shown here yet."),
      ).toBeTruthy();
      expect(screen.getByText("board")).toBeTruthy();
      expect(screen.queryByTestId("canvas-editor")).toBeNull();
      expect(mocks.editorUnmounts).toBe(1);
      const cancelled = await late;
      expect(cancelled instanceof Error ? cancelled.name : null).toBe(
        "AbortError",
      );
    });

    it("draws the replacement's own head once it is answered", async () => {
      await showBoards();
      act(() => {
        rig.lane.upsert(replacement(null));
      });
      await screen.findByText("Its content can't be shown here yet.");

      act(() => {
        rig.lane.upsert(replacement(confirmedHead({ [B_PATH]: SHA_B }, 2)));
      });

      await screen.findByTestId("canvas-editor");
      expect(latestEditor().boardFiles).toEqual(new Set([B_PATH]));
    });
  });

  describe("a board first read while the answer is unavailable but retains the head", () => {
    async function retainHeadUnavailable(): Promise<ArtifactSource> {
      const source = await showBoards();
      act(() => {
        rig.lane.upsert(placement(null, AT_DESIGNS));
      });
      expect(pinCoverage()).toBe("unavailable");
      return source;
    }

    it("waits for an answer, then sends the read once and delivers it", async () => {
      const source = await retainHeadUnavailable();

      const waiting = read(source, SHA_B);
      act(() => {
        rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 2), AT_DESIGNS));
      });

      expect(deliveredBytes(await waiting)).toEqual(
        Array.from(BOARD_B.slice(0, 8)),
      );
      expect(readsOf(SHA_B)).toHaveLength(1);
    });

    it("ends the read failed, without sending it, when the next answer drops the object", async () => {
      const source = await retainHeadUnavailable();

      const waiting = read(source, SHA_B);
      act(() => {
        rig.lane.upsert(
          placement(confirmedHead({ [A_PATH]: SHA_A }, 2), AT_DESIGNS),
        );
      });

      expect(await waiting).toEqual({ unavailable: "failed" });
      expect(readsOf(SHA_B)).toEqual([]);
    });

    it("sends nothing for a read whose signal aborts while it waits", async () => {
      const source = await retainHeadUnavailable();
      const controller = new AbortController();

      const waiting = source.readSpan(SHA_B, 0, 8, controller.signal).then(
        () => "ended",
        () => "ended",
      );
      controller.abort();
      // The byte cache cancels its underlying read once the caller has settled.
      expect(await waiting).toBe("ended");
      act(() => {
        rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 2), AT_DESIGNS));
      });

      expect(readsOf(SHA_B)).toEqual([]);
    });
  });

  describe("a board at an address longer than the sandbox serves", () => {
    const FOLDER = "x".repeat(62);
    const LONG_AT = {
      parentId: "plan",
      relativePath: Array.from({ length: 16 }, () => FOLDER).join("/"),
    };
    // `plan/` and the 16 folders: a folder the sandbox serves, but not with
    // `boards/overview.html` or `images/diagram.png` under it.
    const FOLDER_PATH = `plan/${LONG_AT.relativePath}`;

    it("still gives board documents and image notes their source: only a board's frame drops it", async () => {
      expect(FOLDER_PATH.length).toBeLessThanOrEqual(1024);
      expect(`${FOLDER_PATH}/boards/overview.html`.length).toBeGreaterThan(
        1024,
      );
      expect(`${FOLDER_PATH}/images/diagram.png`.length).toBeGreaterThan(1024);
      rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), LONG_AT));
      mountCanvas();
      await screen.findByTestId("canvas-editor");

      expect(boardSource("boards/overview.html").treePath).toBe(FOLDER_PATH);
      expect(boardSource("images/diagram.png").treePath).toBe(FOLDER_PATH);
    });
  });

  describe("in an app that draws no canvas", () => {
    beforeEach(() => {
      mocks.runnerHost = null;
    });

    it("pins only the row, opens no layout and holds no lease, and says where to open the canvas", async () => {
      rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), AT_DESIGNS));
      mountCanvas();

      expect(
        await screen.findByText(
          "Open this canvas in the desktop or mobile app.",
        ),
      ).toBeTruthy();
      await waitFor(() => {
        expect(pinGradesOf("board")).not.toEqual([]);
      });
      expect(new Set(pinGradesOf("board"))).toEqual(new Set(["row"]));
      expect(mocks.layoutOpens).toEqual([]);
      expect(mocks.leases.filter((id) => id !== null)).toEqual([]);
    });

    it.each([
      ["deleted", () => rig.lane.remove([markerOf("board")])],
      ["unknown", () => rig.lane.forget(["board"])],
      [
        "replaced by an html artifact",
        () =>
          rig.lane.upsert(
            placementAs("html", confirmedHead({ "index.html": SHA_A }, 2)),
          ),
      ],
    ] as const)(
      "says the artifact is unavailable once it is %s",
      async (_name, retire) => {
        rig.lane.upsert(placement(confirmedHead(HEAD_ONE, 1), AT_DESIGNS));
        mountCanvas();
        await screen.findByText(
          "Open this canvas in the desktop or mobile app.",
        );

        act(() => {
          retire();
        });

        expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
      },
    );
  });
});
