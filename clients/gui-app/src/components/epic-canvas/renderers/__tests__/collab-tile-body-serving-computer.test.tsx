import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { act, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createContext, use, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { resetReadingPositionServiceForTests } from "@/lib/reading-position";
import {
  EpicSessionContext,
  EpicSessionPresentationContext,
} from "@/lib/registries/epic-session-registry";
import {
  useWaitRigHooks,
  WAIT_RIG_BASE_TEXT,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  NOTHING_KEPT,
  openOnTwoComputers,
  type DocumentCopies,
  type FirstComputerKind,
  type TwoComputerRig,
} from "@/lib/registries/test-support/two-computer-document-rig";
import { createAppQueryClient } from "@/lib/query-client";
import { CollabTileBody } from "../collab-tile-body";

/** What the tile was given at one draw, and what that makes of `bodyPending`. */
interface TileDraw {
  /** Which mount of the tile drew: a new number means a parent drew the tile anew. */
  readonly mount: number;
  readonly taskShown: boolean;
  /** The session a held body comes from, by the order sessions were first seen; null with nothing held. */
  readonly held: number | null;
  readonly fragment: string;
  readonly awareness: boolean;
  /** The terms of the tile's pending test that were true, in the order the code writes them. */
  readonly pending: readonly string[];
}

const { projection, record } = vi.hoisted(() => {
  const draws: TileDraw[] = [];
  const events: string[] = [];
  return {
    projection: {
      commentsUnavailable: false,
      children: [] as readonly string[],
      viewer: false,
    },
    record: {
      draws,
      /** Mounts, unmounts and what stood in the tile's place, in order. */
      events,
      mounts: 0,
      sources: [] as object[],
      // One draw of the tile, filled hook by hook. The tile reads the four in
      // one synchronous draw, the held body first and the shown task last, so
      // a `useEpicShown` with nothing begun belongs to another component.
      current: null as {
        mount: number;
        held: number | null;
        fragment: TileDraw["fragment"];
        awareness: boolean;
      } | null,
    },
  };
});

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  const { useEffect, useRef } = await import("react");
  const sourceNumber = (source: object): number => {
    const known = record.sources.indexOf(source);
    if (known >= 0) return known;
    record.sources.push(source);
    return record.sources.length - 1;
  };
  return {
    ...actual,
    useEpicCommentsHaveNoUsableRoom: () => projection.commentsUnavailable,
    useChildIdsOf: () => projection.children,
    useEpicPermissionRole: () => (projection.viewer ? "viewer" : "owner"),
    // Pass-throughs: the tile gets exactly what the app gives it. A second
    // reader beside the tile would take a hold of its own on the body.
    useHeldEpicArtifactBody: (
      ...args: Parameters<typeof actual.useHeldEpicArtifactBody>
    ) => {
      const mount = useRef(0);
      if (mount.current === 0) {
        record.mounts += 1;
        mount.current = record.mounts;
      }
      useEffect(() => {
        const number = mount.current;
        record.events.push(`tile mount ${String(number)}`);
        return () => {
          record.events.push(`tile unmount ${String(number)}`);
        };
      }, []);
      const held = actual.useHeldEpicArtifactBody(...args);
      record.current = {
        mount: mount.current,
        held: held === null ? null : sourceNumber(held.source),
        fragment: "none",
        awareness: false,
      };
      return held;
    },
    useEpicArtifactFragment: (
      ...args: Parameters<typeof actual.useEpicArtifactFragment>
    ) => {
      const fragment = actual.useEpicArtifactFragment(...args);
      if (record.current !== null) {
        if (fragment === null) record.current.fragment = "none";
        else if (fragment.doc === null)
          record.current.fragment = "without a document";
        else record.current.fragment = fragment.doc.guid;
      }
      return fragment;
    },
    useEpicArtifactBodyAwareness: (
      ...args: Parameters<typeof actual.useEpicArtifactBodyAwareness>
    ) => {
      const awareness = actual.useEpicArtifactBodyAwareness(...args);
      if (record.current !== null)
        record.current.awareness = awareness !== null;
      return awareness;
    },
    useEpicShown: () => {
      const taskShown = actual.useEpicShown();
      const draw = record.current;
      record.current = null;
      if (draw !== null) {
        const pending = [
          ...(!taskShown && draw.held === null
            ? ["the task is not shown and nothing is held"]
            : []),
          ...(draw.fragment === "none" ? ["no body"] : []),
          ...(draw.fragment === "without a document"
            ? ["a body without a document"]
            : []),
          ...(draw.awareness ? [] : ["no awareness"]),
        ];
        const next: TileDraw = { ...draw, taskShown, pending };
        const last = record.draws.at(-1);
        // Only a draw that differs from the one before is a line.
        if (last === undefined || JSON.stringify(last) !== JSON.stringify(next))
          record.draws.push(next);
      }
      return taskShown;
    },
  };
});

vi.mock("@/components/comments", () => ({
  FloatingDraftPopover: () => null,
  ThreadAnchorHoverPopover: () => null,
}));
vi.mock("@/editor-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/editor-core")>();
  return {
    ...actual,
    applyCommentDecorationSnapshot: () => undefined,
    ArtifactLinkPopover: () => null,
    ArtifactToolbar: () => null,
    deriveCollabUser: () => ({ name: "Guest", color: "#000" }),
    updateArtifactToolbarPosition: () => undefined,
  };
});
vi.mock("@/hooks/comments/use-activate-comment-thread", () => ({
  useActivateCommentThread: () => () => undefined,
}));
vi.mock("@/hooks/comments/use-epic-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-epic-comment-threads")
    >();
  return {
    ...actual,
    useEpicCommentThreadsForClient: () => ({
      data: undefined,
      dataUpdatedAt: 0,
    }),
  };
});
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/lib/attachments/use-artifact-attachment-scope-value", () => ({
  useArtifactAttachmentScopeValue: () => null,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/lib/comments/comment-editor-registry", () => ({
  registerCommentEditor: () => () => undefined,
}));
vi.mock("@/lib/comments/start-comment-draft", () => ({
  startCommentDraft: () => ({ started: false }),
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: () => undefined,
}));
vi.mock("../use-artifact-doc-title-follow", () => ({
  useArtifactDocTitleFollow: () => undefined,
}));
vi.mock("../use-artifact-link-opener", () => ({
  useArtifactLinkOpener: () => ({ openLink: () => undefined }),
}));
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));

vi.mock("@/components/epic-canvas/panels/epic-usage-entry-point", () => ({
  EpicUsageRequestDialog: () => null,
}));
vi.mock(
  "@/components/factory-dashboard/changes/dashboard-drafted-requests",
  () => ({ DashboardDraftedRequests: () => null }),
);
vi.mock("@/providers/resources-stream-mount", () => ({
  EpicResourcesFallbackMount: () => null,
}));
vi.mock("@/components/epic-canvas/chat-stream-prewarm", () => ({
  ChatStreamPrewarm: () => null,
}));

const ArtifactContext = createContext("");
vi.mock(
  "@/components/epic-canvas/canvas/tile-canvas",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/canvas/tile-canvas")
    >()),
    TileCanvas: function TileCanvas(props: { readonly tabId: string }) {
      const artifactId = use(ArtifactContext);
      // No document is open in the tab.
      if (artifactId === "") return null;
      return (
        <TabHostProvider hostId="host-a">
          <CollabTileBody
            node={{
              id: artifactId,
              instanceId: "test-tile-instance",
              type: "spec",
              name: "Document",
              hostId: "host-a",
            }}
            viewTabId={props.tabId}
            tileId="test-pane"
            isActive
            testId="focus-tile"
          />
        </TabHostProvider>
      );
    },
  }),
);

const noop = (): void => undefined;
const AT = "published".length;

function Surface(props: {
  readonly rig: TwoComputerRig;
  /** False once the person has closed the document's tile; the task stays open. */
  readonly documentOpen: boolean;
}) {
  const { rig, documentOpen } = props;
  // The tab is handed whatever session the controller shows, at every
  // moment: nothing here takes the tile or its session away.
  const snapshot = useSyncExternalStore(
    (listener) => rig.controller.subscribe(listener),
    () => rig.controller.readTabSnapshot(rig.epicId, rig.tabId),
  );
  return (
    <EpicSessionContext.Provider value={snapshot.handle}>
      <EpicSessionPresentationContext.Provider
        value={{
          ...snapshot.presentation,
          retry: () => rig.controller.retry(rig.epicId),
          openOnOriginalHost: noop,
        }}
      >
        <ArtifactContext.Provider value={documentOpen ? rig.artifactId : ""}>
          <EpicSurfaceActiveContext value={false}>
            <EpicShell epicId={rig.epicId} tabId={rig.tabId} />
          </EpicSurfaceActiveContext>
        </ArtifactContext.Provider>
      </EpicSessionPresentationContext.Provider>
    </EpicSessionContext.Provider>
  );
}

function editorNow(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-artifact-editor]");
}

/** The document's text on screen, or null with no editor. */
function onScreen(): string | null {
  return editorNow()?.textContent ?? null;
}

/** The person clicks behind `text` in the document. */
function placeCaretBehind(text: string): void {
  const editor = editorNow();
  const paragraph = editor?.querySelector("p") ?? null;
  const whole = paragraph?.textContent ?? "";
  const at = whole.lastIndexOf(text);
  if (editor === null || paragraph === null || at < 0)
    throw new Error(`Expected "${text}" in the document`);
  const targetOffset = at + text.length;
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let targetNode: Node | null = null;
  let localOffset = 0;
  while (walker.nextNode() !== null) {
    const node = walker.currentNode;
    const len = node.textContent?.length ?? 0;
    if (seen + len >= targetOffset) {
      targetNode = node;
      localOffset = targetOffset - seen;
      break;
    }
    seen += len;
  }
  if (targetNode === null)
    throw new Error(`Expected text node for "${text}" in the document`);
  act(() => {
    editor.focus();
    window
      .getSelection()
      ?.setBaseAndExtent(targetNode, localOffset, targetNode, localOffset);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

/** The person clicks behind "published" in the document. */
function placeCaret(): void {
  const editor = editorNow();
  const text = editor?.querySelector("p")?.firstChild ?? null;
  if (editor === null || text === null)
    throw new Error("Expected the document's text");
  act(() => {
    editor.focus();
    window.getSelection()?.setBaseAndExtent(text, AT, text, AT);
  });
}

const COPIES = [
  "share one history",
  "each have a history of their own",
] as const;

const STOPS = [
  "at once",
  "after its connections broke",
  "and leaves the app's list of computers",
  "as the app's own computer, which leaves its list",
  "as the app's own computer, and the app sets its connections up anew",
] as const;

const FIRST_COMPUTER = {
  "at once": "not listed",
  "after its connections broke": "not listed",
  "and leaves the app's list of computers": "another computer",
  "as the app's own computer, which leaves its list": "this computer",
  "as the app's own computer, and the app sets its connections up anew":
    "this computer",
} as const;

/** A task on the first computer, its document in a tile, the caret in it. */
async function openDocumentOnFirstComputer(
  name: string,
  firstComputer: FirstComputerKind,
  copies: DocumentCopies,
) {
  const rig = await openOnTwoComputers(
    `${name}-${String(copies.length)}`,
    firstComputer,
    copies,
  );
  const queryClient = createAppQueryClient();
  const surface = (documentOpen: boolean) => (
    <QueryClientProvider client={queryClient}>
      <Surface rig={rig} documentOpen={documentOpen} />
    </QueryClientProvider>
  );
  const { rerender, unmount } = render(surface(true));
  await rig.firstComputerServesBody();
  await waitFor(() => expect(onScreen()).toBe(WAIT_RIG_BASE_TEXT));
  placeCaret();
  return {
    rig,
    tile: watchTile(),
    /** The person closes the document's tile; the task stays open. */
    closeDocument: () => rerender(surface(false)),
    /** The person opens the document's tile again. */
    openDocument: () => rerender(surface(true)),
    /** The person closes the task's tab. */
    closeTab: async () => {
      unmount();
      await rig.closeTask();
    },
  };
}

const TILE_TEST_ID = "focus-tile";

interface TileWatch {
  readonly stood: string[];
  readonly keys: string[];
  readonly now: () => string;
  readonly look: (when: string) => void;
}

/** What stands in the tile's place: an editor (numbered as first seen), a placeholder by its test id, or nothing. */
function watchTile(): TileWatch {
  const editors: HTMLElement[] = [];
  const stood: string[] = [];
  const keys: string[] = [];
  const now = (): string => {
    const editor = document.querySelector<HTMLElement>(
      "[data-artifact-editor]",
    );
    if (editor !== null) {
      if (!editors.includes(editor)) editors.push(editor);
      return `editor ${String(editors.indexOf(editor) + 1)}`;
    }
    const placeholder = document.querySelector<HTMLElement>(
      `[data-testid^="${TILE_TEST_ID}-"]`,
    );
    return placeholder === null
      ? "nothing"
      : `placeholder ${placeholder.dataset.testid ?? ""}`;
  };
  const note = (): void => {
    const what = now();
    if (stood.at(-1) !== what) {
      stood.push(what);
      record.events.push(what);
    }
  };
  note();
  const observer = new MutationObserver(note);
  observer.observe(document.body, { childList: true, subtree: true });
  // Where each key went: a key with no editor under it is typed into nothing.
  const onKey = (event: KeyboardEvent): void => {
    const editor = document.querySelector<HTMLElement>(
      "[data-artifact-editor]",
    );
    const inEditor = editor !== null && event.target === editor;
    keys.push(`${event.key}:${inEditor ? now() : "no editor"}`);
  };
  document.addEventListener("keydown", onKey, true);
  onTestFinished(() => {
    observer.disconnect();
    document.removeEventListener("keydown", onKey, true);
  });
  /** Notes what the document reads at a named moment. */
  const look = (when: string): void => {
    record.events.push(`${when}: ${onScreen() ?? "no document"}`);
  };
  return { stood, keys, now, look };
}

/** The caret as an offset in the first paragraph's text, or null when it is not a caret there. */
function caretOffset(): number | null {
  const editor = document.querySelector<HTMLElement>("[data-artifact-editor]");
  const selection = window.getSelection();
  const text = editor?.querySelector("p")?.firstChild ?? null;
  if (editor === null || selection === null || text === null) return null;
  if (document.activeElement !== editor) return null;
  if (!selection.isCollapsed || selection.anchorNode !== text) return null;
  return selection.anchorOffset;
}

/** Runs a row; a failure also says what the tile was given and what stood in its place. */
async function told(
  rig: TwoComputerRig,
  tile: TileWatch,
  row: () => Promise<void>,
): Promise<void> {
  try {
    await row();
  } catch (error) {
    const seen = JSON.stringify(
      {
        serves: rig.servingHostId(),
        sessions: rig.sessions(),
        kept: rig.kept(),
        first: rig.holds("first"),
        second: rig.holds("second"),
        third: rig.holds("third"),
        stood: tile.stood,
        keys: tile.keys,
        draws: record.draws,
        events: record.events,
      },
      null,
      1,
    );
    if (error instanceof Error)
      error.message = `${error.message}\n\nWhat the tile was given and what stood in its place:\n${seen}`;
    throw error;
  }
}

/**
 * The person types "a", which the first computer saves, and "b", which it is
 * sent and never saves. It stops, and "c" is typed before the second computer
 * has the task.
 */
async function typeWhileFirstComputerStops(
  rig: TwoComputerRig,
  stops: (typeof STOPS)[number],
): Promise<void> {
  await userEvent.keyboard("a");
  expect(await rig.firstComputerSaves(), "writes the first computer took").toBe(
    1,
  );
  expect(rig.holds("second"), "the second computer's copy").toEqual([
    "publisheda words",
  ]);
  if (stops === "after its connections broke") {
    rig.firstComputerLosesConnection();
    await rig.flush();
  }
  await userEvent.keyboard("b");
  await rig.flush();
  await act(() => rig.firstComputerStops());
  if (FIRST_COMPUTER[stops] !== "not listed") {
    act(() => rig.firstComputerLeavesList());
    await rig.flush();
  }
  if (stops.endsWith("sets its connections up anew")) {
    act(() => rig.appSetsUpConnectionsAnew());
    await rig.flush();
  }
  await userEvent.keyboard("c");
  await rig.flush();
}

describe.each(COPIES)(
  "typing in a document while another computer takes over the task, when the computers' copies of the document %s",
  (copies) => {
    useWaitRigHooks();

    beforeEach(() => {
      resetReadingPositionServiceForTests();
      projection.commentsUnavailable = false;
      projection.children = [];
      projection.viewer = false;
      record.draws.length = 0;
      record.events.length = 0;
      record.sources.length = 0;
      record.mounts = 0;
      record.current = null;
    });

    it.each(STOPS)(
      "keeps the document on screen and an editor under every key when the first computer stops %s",
      async (stops) => {
        const { rig, tile } = await openDocumentOnFirstComputer(
          `stays-${String(stops.length)}`,
          FIRST_COMPUTER[stops],
          copies,
        );
        await told(rig, tile, async () => {
          await typeWhileFirstComputerStops(rig, stops);
          await rig.secondComputerOpensTask();
          await userEvent.keyboard("d");
          await rig.secondComputerServesBody();
          await userEvent.keyboard("e");
          await rig.flush();
          expect(rig.servingHostId(), "serves the task").toBe("host-b");
          expect(
            tile.keys.filter((key) => key.endsWith("no editor")),
            "keys typed with no editor",
          ).toEqual([]);
          expect(
            tile.stood.filter((what) => !what.startsWith("editor")),
            "what stood in the document's place besides an editor",
          ).toEqual([]);
        });
      },
      30_000,
    );

    it.each(
      STOPS.flatMap((stops) => [
        [stops, "waits for them before typing on", ""] as const,
        [stops, "types on before they are back", "xyz"] as const,
      ]),
    )(
      "reads in the order typed when the first computer stops %s and the person %s",
      async (stops, _when, typedSince) => {
        const { rig, tile } = await openDocumentOnFirstComputer(
          `order-${String(stops.length)}-${String(typedSince.length)}`,
          FIRST_COMPUTER[stops],
          copies,
        );
        await told(rig, tile, async () => {
          await typeWhileFirstComputerStops(rig, stops);
          await rig.secondComputerOpensTask();
          await rig.secondComputerServesBody();
          await waitFor(() => expect(onScreen()).not.toBeNull());
          if (typedSince === "")
            await waitFor(() => expect(onScreen()).toContain("b"));
          else await userEvent.keyboard(typedSince);
          await rig.secondComputerSaves();
          await waitFor(() => expect(onScreen()).toContain("b"));
          await userEvent.keyboard("!");
          await rig.secondComputerSaves();
          const typed = `abc${typedSince}!`;
          expect(onScreen(), "the document on screen").toBe(
            `published${typed} words`,
          );
          expect(caretOffset(), "the caret").toBe(AT + typed.length);
          expect(rig.holds("second"), "the second computer's copy").toEqual([
            `published${typed} words`,
          ]);
        });
      },
      30_000,
    );
  },
);

const ENDINGS = [
  "the app loads the task again from nothing",
  "the app's worker for the task dies",
  "the computer's version falls below the minimum and it updates",
  "the computer's version falls below the minimum and another computer takes over",
  "the computer's identity rotates",
] as const;

const TYPES_ON = [
  ["waits for them before typing on", ""],
  ["types on before they are back", "xyz"],
] as const;

type ReplacementEnding = (typeof ENDINGS)[number];

function firstComputerForEnding(ending: ReplacementEnding): FirstComputerKind {
  if (ending === "the computer's identity rotates") return "another computer";
  if (ending.startsWith("the computer's version falls below"))
    return "this computer";
  return "not listed";
}

function caretAnchorOnScreen(): string {
  const current = onScreen();
  if (current?.includes("abc") === true) return "abc";
  if (current?.includes("ab") === true) return "ab";
  return "a";
}

function triggerReplacementEnding(
  rig: TwoComputerRig,
  ending: ReplacementEnding,
): void {
  if (ending === "the app's worker for the task dies") {
    rig.appWorkerDies();
    return;
  }
  if (ending === "the computer's identity rotates") {
    act(() => rig.firstComputerRotatesIdentity());
    return;
  }
  if (ending.startsWith("the computer's version falls below")) {
    act(() => rig.firstComputerVersionFallsBelowMinimum());
    return;
  }
  rig.appLoadsTaskAgain();
}

async function recoverAfterReplacementEnding(
  rig: TwoComputerRig,
  ending: ReplacementEnding,
): Promise<void> {
  if (ending === "the app's worker for the task dies") {
    await rig.personRetriesTask();
    await rig.firstComputerOpensTaskAgain();
    return;
  }
  if (ending === "the computer's identity rotates") {
    await rig.firstComputerOpensTaskAgain();
    return;
  }
  if (
    ending === "the computer's version falls below the minimum and it updates"
  ) {
    act(() => rig.firstComputerUpdatesToMinimum());
    await rig.flush();
    await rig.firstComputerOpensTaskAgain();
    return;
  }
  if (ending.endsWith("another computer takes over")) {
    await act(() => rig.firstComputerStops());
    await rig.flush();
    await rig.secondComputerOpensTask();
    return;
  }
  await rig.firstComputerServesTaskAgain();
}

async function waitForSavedAndRetired(
  rig: TwoComputerRig,
  targetComputer: "first" | "second",
  expected: string,
  save: () => Promise<number>,
): Promise<void> {
  const settleDeadline = Date.now() + 3000;
  while (Date.now() < settleDeadline) {
    await save();
    const kept = rig.kept();
    const clean =
      !kept.unsynced &&
      kept.keptSessions === 0 &&
      kept.keptAsSources === 0 &&
      kept.heldDocuments.length === 0;
    if (rig.holds(targetComputer)[0] === expected && clean) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe.each(COPIES)(
  "typing in a document whose editor the app replaces, when the computers' copies of the document %s",
  (copies) => {
    useWaitRigHooks();

    beforeEach(() => {
      resetReadingPositionServiceForTests();
      projection.commentsUnavailable = false;
      projection.children = [];
      projection.viewer = false;
      record.draws.length = 0;
      record.events.length = 0;
      record.sources.length = 0;
      record.mounts = 0;
      record.current = null;
    });

    it("discards unanswered words when another account signs in", async () => {
      const { rig, tile } = await openDocumentOnFirstComputer(
        "another-account",
        "another computer",
        copies,
      );
      await told(rig, tile, async () => {
        await userEvent.keyboard("a");
        expect(
          await rig.firstComputerSaves(),
          "writes the first computer took",
        ).toBe(1);
        await userEvent.keyboard("b");
        await rig.flush();
        act(() => rig.anotherAccountSignsIn());
        await rig.flush();
        await rig.firstComputerOpensTaskAgain();
        await rig.firstComputerServesBody();
        await waitFor(() => expect(onScreen()).not.toBeNull());
        await rig.firstComputerSaves();
        expect(onScreen(), "the second account's document on screen").toBe(
          "publisheda words",
        );
        expect(rig.holds("first"), "the computer's copy").toEqual([
          "publisheda words",
        ]);
        expect(rig.kept(), "what the app still keeps of the task").toEqual(
          NOTHING_KEPT,
        );
      });
    }, 30_000);

    it("keeps the old session unmarked as a carry source when the computer changes owner", async () => {
      const { rig, tile } = await openDocumentOnFirstComputer(
        "another-owner",
        "another computer",
        copies,
      );
      await told(rig, tile, async () => {
        await userEvent.keyboard("a");
        expect(
          await rig.firstComputerSaves(),
          "writes the first computer took",
        ).toBe(1);
        await userEvent.keyboard("b");
        await rig.flush();
        act(() => rig.firstComputerChangesOwner());
        await rig.flush();
        await rig.firstComputerOpensTaskAgain();
        await rig.firstComputerServesBody();
        await waitFor(() => expect(onScreen()).not.toBeNull());
        await rig.firstComputerSaves();
        expect(rig.kept(), "what the app still keeps of the task").toEqual({
          unsynced: true,
          keptSessions: 1,
          keptAsSources: 0,
          heldDocuments: [],
        });
      });
    }, 30_000);

    it("keeps the old session unmarked as a carry source when the computer falls below the minimum version without its owner", async () => {
      const { rig, tile } = await openDocumentOnFirstComputer(
        "floor-no-owner",
        "this computer",
        copies,
      );
      await told(rig, tile, async () => {
        await userEvent.keyboard("a");
        expect(
          await rig.firstComputerSaves(),
          "writes the first computer took",
        ).toBe(1);
        await userEvent.keyboard("b");
        await rig.flush();
        act(() => rig.firstComputerVersionFallsBelowMinimumWithoutOwner());
        await rig.flush();
        expect(rig.presentation().kind, "presentation after drop").toBe(
          "failed",
        );
        act(() => rig.firstComputerUpdatesToMinimum());
        await rig.flush();
        await rig.firstComputerOpensTaskAgain();
        await rig.firstComputerServesBody();
        await waitFor(() => expect(onScreen()).not.toBeNull());
        await rig.firstComputerSaves();
        expect(rig.kept(), "what the app still keeps of the task").toEqual({
          unsynced: true,
          keptSessions: 1,
          keptAsSources: 0,
          heldDocuments: [],
        });
      });
    }, 30_000);

    it.each(
      ENDINGS.flatMap((ending) =>
        TYPES_ON.map(
          ([when, typedSince]) => [ending, when, typedSince] as const,
        ),
      ),
    )(
      "reads in the order typed when %s and the person %s",
      async (ending, _when, typedSince) => {
        const { rig, tile } = await openDocumentOnFirstComputer(
          `ending-${String(ending.length)}-${String(typedSince.length)}`,
          firstComputerForEnding(ending),
          copies,
        );
        await told(rig, tile, async () => {
          await userEvent.keyboard("a");
          expect(
            await rig.firstComputerSaves(),
            "writes the first computer took",
          ).toBe(1);
          await userEvent.keyboard("b");
          await rig.flush();
          tile.look("before");
          triggerReplacementEnding(rig, ending);
          await rig.flush();
          if (
            ending === "the app's worker for the task dies" ||
            ending.startsWith("the computer's version falls below")
          ) {
            expect(rig.presentation().kind, "presentation after trigger").toBe(
              "failed",
            );
          }
          tile.look("after");
          await userEvent.keyboard("c");
          await rig.flush();
          await recoverAfterReplacementEnding(rig, ending);
          tile.look("the computer has served the task again");
          await userEvent.keyboard("d");
          const movesToSecond = ending.endsWith("another computer takes over");
          if (movesToSecond) await rig.secondComputerServesBody();
          else await rig.firstComputerServesBody();
          await waitFor(() => expect(onScreen()).not.toBeNull());
          tile.look("the computer has served the document again");
          if (typedSince !== "") {
            placeCaretBehind(caretAnchorOnScreen());
            await userEvent.keyboard(typedSince);
          }
          const save = () =>
            movesToSecond
              ? rig.secondComputerSaves()
              : rig.firstComputerSaves();
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            await save();
            if (onScreen()?.includes("ab") === true) break;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          tile.look("after waiting for held letters");
          if (typedSince === "") placeCaretBehind(caretAnchorOnScreen());
          await userEvent.keyboard("!");
          const cEnteredEditor = tile.keys.includes("c:editor 1");
          const typed = `ab${cEnteredEditor ? "c" : ""}${typedSince}!`;
          const expected = `published${typed} words`;
          const targetComputer = movesToSecond ? "second" : "first";
          await waitForSavedAndRetired(rig, targetComputer, expected, save);
          tile.look("at the end");
          expect(onScreen(), "the document on screen").toBe(expected);
          expect(
            rig.holds(targetComputer),
            "the serving computer's copy",
          ).toEqual([expected]);
          expect(rig.kept(), "what the app still keeps of the task").toEqual(
            NOTHING_KEPT,
          );
        });
      },
      30_000,
    );

    it.each(TYPES_ON)(
      "reads in the order typed when the document is closed, another computer takes over, the document is opened again and the person %s",
      async (_when, typedSince) => {
        const { rig, tile, closeDocument, openDocument } =
          await openDocumentOnFirstComputer(
            `reopened-${String(typedSince.length)}`,
            "not listed",
            copies,
          );
        await told(rig, tile, async () => {
          await userEvent.keyboard("a");
          expect(
            await rig.firstComputerSaves(),
            "writes the first computer took",
          ).toBe(1);
          await userEvent.keyboard("b");
          await rig.flush();
          closeDocument();
          await rig.flush();
          await act(() => rig.firstComputerStops());
          await rig.flush();
          await rig.secondComputerOpensTask();
          openDocument();
          await rig.flush();
          tile.look("the document is opened again");
          await rig.secondComputerServesBody();
          await waitFor(() => expect(onScreen()).not.toBeNull());
          tile.look("the second computer has served the document");
          if (typedSince === "") {
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              await rig.secondComputerSaves();
              if (onScreen()?.includes("ab") === true) break;
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            expect(onScreen()).toContain("ab");
            tile.look("the letters are back");
            placeCaretBehind("ab");
          } else {
            // The person sees their last letter missing and types where they
            // stopped.
            placeCaretBehind(onScreen()?.includes("ab") === true ? "ab" : "a");
            await userEvent.keyboard(typedSince);
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              await rig.secondComputerSaves();
              if (onScreen()?.includes("ab") === true) break;
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            expect(onScreen()).toContain("ab");
            tile.look("the letters are back");
          }
          await userEvent.keyboard("!");
          await rig.secondComputerSaves();
          const typed = `ab${typedSince}!`;
          expect(onScreen(), "the document on screen").toBe(
            `published${typed} words`,
          );
          expect(rig.holds("second"), "the second computer's copy").toEqual([
            `published${typed} words`,
          ]);
          expect(rig.kept(), "what the app still keeps of the task").toEqual(
            NOTHING_KEPT,
          );
        });
      },
      30_000,
    );
  },
);
