/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
/**
 * What the suites that type in a document while its computer goes away share
 * (`collab-tile-body-*-histor*.test.tsx`): the stand-ins around the real tile,
 * the person's hands and eyes, and the record of what stood in the tile's
 * place. Import it before anything that imports the tile, so the stand-ins are
 * registered first.
 */
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { act, render, waitFor } from "@testing-library/react";
import { createContext, use, useSyncExternalStore } from "react";
import { expect, onTestFinished, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { resetReadingPositionServiceForTests } from "@/lib/reading-position";
import {
  EpicSessionContext,
  EpicSessionPresentationContext,
} from "@/lib/registries/epic-session-registry";
import { WAIT_RIG_BASE_TEXT } from "@/lib/registries/test-support/epic-session-wait-rig";
import {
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
export const AT = "published".length;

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
export function onScreen(): string | null {
  return editorNow()?.textContent ?? null;
}

/** The person clicks behind `text` in the document. */
export function placeCaretBehind(text: string): void {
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

/** A task on the first computer, its document in a tile, the caret in it. */
export async function openDocumentOnFirstComputer(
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

/** Runs a row; a failure also says what the tile was given and what stood in its place. */
export async function told(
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

/** An empty record and the default stand-ins, before each row. */
export function resetTileRecord(): void {
  resetReadingPositionServiceForTests();
  projection.commentsUnavailable = false;
  projection.children = [];
  projection.viewer = false;
  record.draws.length = 0;
  record.events.length = 0;
  record.sources.length = 0;
  record.mounts = 0;
  record.current = null;
}
