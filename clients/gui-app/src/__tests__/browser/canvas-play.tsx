import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { useStore } from "zustand";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { EpicReadArtifactObjectRequest } from "@traycer/protocol/host/epic/artifact-objects";
import type { EpicEditArtboardRequest } from "@traycer/protocol/host/epic/artboard-edit";
import type {
  CommentThreadWire,
  CreateCommentThreadRequest,
  ListCommentThreadsRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import { insertTid } from "@traycer/html-source";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  SandboxArtifactBridge,
  SandboxArtifactCancel,
  SandboxArtifactOriginParts,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { parseArtifactAddress } from "@/lib/sandbox/artifact-serving/artifact-address";
import { CommentSidebarPanel } from "@/components/comments";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { CanvasArtifactSurface } from "@/components/canvas-artifact/canvas-artifact-surface";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import { openProofCanvas } from "@/components/canvas-artifact/canvas-proof-fixture";
import { CanvasArtifactFixtureProvider } from "@/components/canvas-artifact/canvas-surface-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  SplitContainer,
  type SplitPaneComponentProps,
} from "@/components/epic-canvas/canvas/split-container";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { answerTextEdit } from "@/components/canvas-artifact/__tests__/canvas-host-edit-test-support";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { DEFAULT_UI_FONT_SIZE } from "@/stores/settings/settings-store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * Two boards, both run live at once (the live budget easily covers two),
 * so the browser spec can prove the claims jsdom cannot: the same iframe
 * (same running document) survives entering/leaving fullscreen and switching
 * the fullscreen board back and forth, a board's own Play makes just that
 * board take input with no "is_interactive" gate, ctrl-wheel zoom is anchored
 * at the cursor, and the fullscreen header's Fit/Fill buttons change the
 * board's measured width.
 *
 * Each board stamps a random token into a visible element the instant its
 * script runs; the token only changes across page LOADS, so comparing it
 * before and after a gesture is how a spec tells "the same live document"
 * from "reloaded".
 */
const EPIC_ID = "play-epic";
const ARTIFACT_ID = "play-artifact";
const VIEW_TAB_ID = "play-view";
const HOST_ID = "play-host";
const BOARD_A_PATH = "boards/a.html";
const BOARD_A_TITLE = "A";
const BOARD_A_SHA = "a".repeat(64);
const BOARD_B_PATH = "boards/b.html";
const BOARD_B_TITLE = "B";
const BOARD_B_SHA = "b".repeat(64);

function boardHtml(
  name: string,
  link: { readonly href: string; readonly label: string } | null,
  withControls: boolean,
): string {
  const anchor =
    link === null
      ? ""
      : `<a href="${link.href}" data-tid="link">${link.label}</a>`;
  // Pinned to separate corners so a click on the board's centre, which
  // several specs use to focus the frame, never lands on a control, and the
  // two controls never share a hit-test target in the scaled fullscreen frame.
  // `#unmarked` has no `data-tid`, so a first comment on it writes an id into
  // the board's file and triggers an in-place adoption + text reload.
  const controls = withControls
    ? `<input data-tid="field" type="text" aria-label="Field" style="position:absolute;top:0;left:0"><input data-tid="check" type="checkbox" aria-label="Check" style="position:absolute;top:0;left:240px;width:24px;height:24px"><p id="unmarked" style="position:absolute;top:16px;right:16px;margin:0;padding:8px 16px">Unmarked</p>`
    : "";
  const mockControls = withControls ? MOCK_CONTROLS : "";
  const mockScript = withControls ? MOCK_SCRIPT : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}body{font:20px sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;height:100vh}.popup{display:none}.popup.open{display:block}</style></head><body>${controls}${mockControls}<div><div data-tid="name">${name}</div><div data-tid="token"></div>${anchor}</div><script>document.querySelector('[data-tid="token"]').textContent = String(Math.random());${mockScript}</script></body></html>`;
}
// What a mock does with Escape, each started by a click and never on at load,
// so a board left alone still gives Escape to the app. The buttons sit along
// the bottom edge, clear of the board's centre and of the field above.
const MOCK_CONTROLS = `<button data-tid="open-popup" style="position:absolute;bottom:0;left:0">Popup</button><button data-tid="open-dialog" style="position:absolute;bottom:0;left:100px">Dialog</button><button data-tid="trap-escape" style="position:absolute;bottom:0;left:200px">Trap</button><button data-tid="open-uncancelled-popup" style="position:absolute;bottom:0;left:300px">Uncancelled</button><button data-tid="start-animation" style="position:absolute;bottom:0;left:420px">Animate</button><div data-tid="popup" class="popup" style="position:absolute;top:60px;left:0">Popup</div><div data-tid="uncancelled-popup" class="popup" style="position:absolute;top:100px;left:0">Uncancelled</div><div data-tid="animated" style="position:absolute;top:60px;right:0">Animated</div><dialog data-tid="dialog">Dialog <button data-tid="dialog-inner">Ok</button></dialog>`;
const MOCK_SCRIPT = `(function(){var popup=document.querySelector('[data-tid="popup"]');var uncancelled=document.querySelector('[data-tid="uncancelled-popup"]');var dialog=document.querySelector('[data-tid="dialog"]');var animated=document.querySelector('[data-tid="animated"]');var trapped=0;var animating=false;var frame=0;
document.addEventListener('keydown',function(e){if(e.key!=='Escape')return;if(popup.classList.contains('open')){e.preventDefault();popup.classList.remove('open');}uncancelled.classList.remove('open');});
document.querySelector('[data-tid="open-popup"]').addEventListener('click',function(){popup.classList.add('open');});
document.querySelector('[data-tid="open-uncancelled-popup"]').addEventListener('click',function(){uncancelled.classList.add('open');});
document.querySelector('[data-tid="open-dialog"]').addEventListener('click',function(){if(!dialog.open)dialog.showModal();});
document.querySelector('[data-tid="trap-escape"]').addEventListener('click',function(){document.addEventListener('keydown',function(e){if(e.key==='Escape'){e.preventDefault();trapped+=1;window.name=String(trapped);}});});
document.querySelector('[data-tid="start-animation"]').addEventListener('click',function(){if(animating)return;animating=true;(function tick(){frame+=1;animated.style.opacity=String(0.5+(frame%50)/100);requestAnimationFrame(tick);})();});})();`;
// A's link carries a query so a click exercises the query-reload path
// (`canvas-bootstrap.ts`'s "navigate" handler); B's carries none, so the
// trip back never needs one.
const BOARD_A_HTML = boardHtml(
  BOARD_A_TITLE,
  {
    href: "b.html?step=2",
    label: "Go to B",
  },
  true,
);
const BOARD_B_HTML = boardHtml(
  BOARD_B_TITLE,
  {
    href: "a.html",
    label: "Go to A",
  },
  false,
);

interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}
interface PlayProbe {
  readonly ready: boolean;
  readonly serve: (url: string) => Promise<ServedFile>;
  /** With `?inPane`, puts an empty pane beside the canvas's; returns its id. */
  readonly splitCanvasPane: () => string | null;
  readonly closeCanvasPane: (paneId: string) => void;
  /** Adds the canvas-point thread (`THREAD_POINT`) to the epic's threads. */
  readonly addPointThread: () => void;
  /**
   * Adds a thread on a drawn item, saved at board A's top left corner, which
   * is where its pin would be if it did not go by the item.
   */
  readonly addItemThread: (noteId: string, threadId: string) => void;
  /** What the open new-comment box is anchored to, or null with none open. */
  readonly draftAnchor: () => unknown;
  /** Puts an item on the canvas, as an agent's write of one does. */
  readonly addNote: (noteId: string, note: CanvasNote) => void;
  /** A comment, on a drawn item or board A's element, with no answer yet. */
  readonly addSavingComment: (
    threadId: string,
    on: { readonly noteId: string } | { readonly elementId: string },
  ) => void;
  /** Adds a second thread on board A's `name` element, the one `THREAD_A` is on. */
  readonly addSecondThreadOnBoardA: () => void;
  /** Makes board B's thread older than board A's, against their page order. */
  readonly makeBoardBThreadOlder: () => void;
  /** Seeds quoted, bare, whole-canvas, resolved, and double-digit threads. */
  readonly seedSidebarPinLayout: () => void;
  /** Rewrites board A's file, as an agent's edit does: new bytes, new hash. */
  readonly rewriteBoardA: () => void;
  /** Holds reads of reloaded board bytes in `readSpan` until released. */
  readonly holdBoardReloadRead: () => void;
  /** True once a reloaded board read is waiting on the hold gate. */
  readonly isBoardReloadReadHeld: () => boolean;
  /** Releases the hold gate so `readSpan` returns the reloaded board bytes. */
  readonly releaseBoardReloadRead: () => void;
  /** True once a reloaded board read has returned its bytes from `readSpan`. */
  readonly isBoardReloadReadComplete: () => boolean;
  /**
   * Reports a changed stylesheet the boards can read, with every board still at
   * the version reported last, as an agent's write of one does.
   */
  readonly changeStylesheet: () => void;
  /** Publishes the stamped board A file into the artifact head, as the host does later. */
  readonly publishStampedBoardA: () => boolean;
}
interface ProbeWindow extends Window {
  __playProbe?: PlayProbe;
}
const probeWindow: ProbeWindow = window;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

const boardABytes = new TextEncoder().encode(BOARD_A_HTML);
const boardBBytes = new TextEncoder().encode(BOARD_B_HTML);
const BOARD_A_REWRITTEN_SHA = "d".repeat(64);
const boardARewrittenBytes = new TextEncoder().encode(
  boardHtml("A2", { href: "b.html?step=2", label: "Go to B" }, true),
);
const bytesBySha = new Map<string, Uint8Array>([
  [BOARD_A_SHA, boardABytes],
  [BOARD_B_SHA, boardBBytes],
  [BOARD_A_REWRITTEN_SHA, boardARewrittenBytes],
]);
let stampCount = 0;
let createdCount = 0;
let pendingStamp: {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: Uint8Array;
} | null = null;
let holdBoardReloadRead = false;
let heldBoardReloadReads = 0;
let completedBoardReloadReads = 0;
let heldReadPromise: Promise<void> | null = null;
let releaseHeldRead: (() => void) | null = null;
const files: Record<string, ArtifactObjectRef> = {
  [BOARD_A_PATH]: {
    sha256: BOARD_A_SHA,
    byteLength: boardABytes.length,
    mediaType: "text/html",
    status: "local-only",
  },
  [BOARD_B_PATH]: {
    sha256: BOARD_B_SHA,
    byteLength: boardBBytes.length,
    mediaType: "text/html",
    status: "local-only",
  },
};
const artifact: ArtifactProjection = {
  id: ARTIFACT_ID,
  kind: "canvas",
  title: "Play",
  layout: "folder",
  folderName: "canvas-play",
  parentId: null,
  artifactRoomId: "play-room",
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: false,
  head: { files, capturedAt: 0 },
};

const query = new URLSearchParams(window.location.search);
// `?rowTitle` puts a title over the row of boards where an agent puts one, 150
// canvas pixels above them, and sizes text as the app does: the tools bar it
// has to open clear of is sized in rem.
const rowTitle = query.has("rowTitle");
if (rowTitle)
  document.documentElement.style.fontSize = `${String(DEFAULT_UI_FONT_SIZE)}px`;

const canvasStore = openProofCanvas(ARTIFACT_ID, {
  v: 1,
  title: "Play",
  pages: [{ id: "page", name: "Page", pos: "0" }],
  boards: {
    [BOARD_A_PATH]: {
      x: 0,
      y: 0,
      w: 640,
      h: 420,
      title: BOARD_A_TITLE,
      page: "page",
      pos: "0",
    },
    [BOARD_B_PATH]: {
      x: 900,
      y: 0,
      w: 640,
      h: 420,
      title: BOARD_B_TITLE,
      page: "page",
      pos: "1",
    },
  },
  notes: rowTitle
    ? { "row-title": { type: "title", x: 0, y: -150, text: "Sign-up flow" } }
    : {},
  order: [BOARD_A_PATH, BOARD_B_PATH],
  extra: {},
});

useAuthStore
  .getState()
  .setSignedIn(
    { userId: "user-1", userName: "U", email: "u@example.invalid" },
    { userId: "user-1", username: "U" },
    [],
  );
const epicHandle = openStoreForTest({
  epicId: EPIC_ID,
  userId: "user-1",
  factories: silentLaneFactories(),
  writeCommand: null,
});
function elementThread(threadId: string, artboard: string): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [
      {
        commentId: `${threadId}-c1`,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: `about ${artboard}` }],
            },
          ],
        },
        createdAt: 1,
        updatedAt: null,
        author: { userId: "user-1", fallbackHandle: "You" },
      },
    ],
    // `data-tid="name"` on each board's own markup is the real anchor target.
    data: {
      createdByUserId: "user-1",
      anchorKind: "element",
      artboard,
      elementId: "name",
      label: "A",
    },
  };
}
const THREAD_A = elementThread("thread-a", BOARD_A_PATH);
const THREAD_B = elementThread("thread-b", BOARD_B_PATH);
const THREAD_A_SECOND: CommentThreadWire = {
  ...elementThread("thread-a-second", BOARD_A_PATH),
  createdAt: 2,
};
// Pinned on empty canvas. It sits before the board threads in the page but is
// created after them, so it is added by `addPointThread` only for the test
// that needs it, not seeded. At the
// initial viewport (60, 150, 0.6) its pin sits at the stage's right and bottom
// edges, where a zoom-out would cut it off if its container clipped.
const POINT_THREAD_X = 2200;
const POINT_THREAD_Y = 1187;
const THREAD_POINT: CommentThreadWire = {
  threadId: "thread-point",
  resolved: false,
  createdAt: 3,
  comments: [
    {
      commentId: "thread-point-c1",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "about empty canvas" }],
          },
        ],
      },
      createdAt: 1,
      updatedAt: null,
      author: { userId: "user-1", fallbackHandle: "You" },
    },
  ],
  data: {
    createdByUserId: "user-1",
    anchorKind: "canvas-point",
    page: "page",
    x: POINT_THREAD_X,
    y: POINT_THREAD_Y,
  },
};

// A local-homed epic needs no cloud verdict for comment reads or writes
// (`isLocalHomedEpicHandle`), and an open records lane makes its seeded
// `commentThreads` slice the authoritative source over the `epic.
// listCommentThreads` poll (`resolveArtifactCommentThreads`) - so the spec
// can seed threads the same way the real client receives them over `/stream`,
// not by answering the poll.
epicHandle.store.setState({
  durabilityStatus: "local",
  recordsTransportStatus: "open",
  artifacts: { byId: { [ARTIFACT_ID]: artifact }, allIds: [ARTIFACT_ID] },
  commentThreads: { byArtifactId: { [ARTIFACT_ID]: [THREAD_A, THREAD_B] } },
});
// `useFrameCommentsEnabled` also gates on this host having negotiated
// `epic.createCommentThread` at `@1.2` - and a canvas-point draft (a click
// on empty canvas) posts only at `@1.3`. A real handshake records it, and
// this fixture's mock messenger never does, so it is recorded directly.
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createCommentThread": { major: 1, minor: 3 },
});

const queryClient = createAppQueryClient();
const SPAN_BYTES = 4 * 1024 * 1024;

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Native handlers reach the page through requests; this one is reached by `serve`. */
class FixtureArtifactBridge implements SandboxArtifactBridge {
  readonly policySource = null;
  private readonly handlers = new Set<
    (request: SandboxArtifactRequest) => void
  >();
  private readonly replies = new Map<
    string,
    (reply: SandboxArtifactReply) => void
  >();
  private requestCounter = 0;

  artifactOrigin({ artifactId, mountId }: SandboxArtifactOriginParts): string {
    return `https://artifact-${artifactId}--${mountId}.traycer-artifact.invalid`;
  }
  register(): Promise<void> {
    return Promise.resolve();
  }
  unregister(): Promise<void> {
    return Promise.resolve();
  }
  onRequest(handler: (request: SandboxArtifactRequest) => void): Disposable {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }
  onCancel(_handler: (cancel: SandboxArtifactCancel) => void): Disposable {
    return { dispose: () => undefined };
  }
  respond(reply: SandboxArtifactReply): Promise<void> {
    this.replies.get(reply.requestId)?.(reply);
    this.replies.delete(reply.requestId);
    return Promise.resolve();
  }

  private ask(mountId: string, path: string, offset: number) {
    const requestId = `play-${String((this.requestCounter += 1))}`;
    return new Promise<SandboxArtifactReply>((resolve) => {
      this.replies.set(requestId, resolve);
      for (const handler of this.handlers)
        handler({ requestId, mountId, path, offset, length: SPAN_BYTES });
    });
  }

  async serve(url: string): Promise<ServedFile> {
    const address = parseArtifactAddress(url);
    if (address === null)
      return { status: 404, mediaType: "text/plain", base64: "" };
    const chunks: Uint8Array[] = [];
    let offset = 0;
    for (;;) {
      const reply = await this.ask(address.mountId, address.path, offset);
      if (reply.kind === "unavailable")
        return { status: reply.status, mediaType: "text/plain", base64: "" };
      chunks.push(reply.bytes);
      offset += reply.bytes.length;
      if (offset >= reply.totalBytes || reply.bytes.length === 0) {
        const whole = new Uint8Array(offset);
        let at = 0;
        for (const chunk of chunks) {
          whole.set(chunk, at);
          at += chunk.length;
        }
        return {
          status: 200,
          mediaType: reply.mediaType,
          base64: base64Of(whole),
        };
      }
    }
  }
}
const artifactBridge = new FixtureArtifactBridge();

const mockRunnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/play",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
// The mock declares `sandboxArtifacts` as null; a browser has no native scheme,
// so the frame would show the desktop-only placeholder instead of the board.
const runnerHost: IRunnerHost = Object.assign(
  Object.create(MockRunnerHost.prototype) as IRunnerHost,
  mockRunnerHost,
  { sandboxArtifacts: artifactBridge },
);
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `play-${String((requestCounter += 1))}`,
    handlers: {
      "host.status": () => ({
        ready: true,
        hostVersion: "1.2.3",
        protocolVersion: { major: 1, minor: 2 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: null,
        updateTransaction: null,
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
        recordsHub: false,
      }),
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
      // The editing panel reads a board's source by hash, as it does live.
      "epic.readArtifactObject": (request: EpicReadArtifactObjectRequest) => {
        const bytes = bytesBySha.get(request.sha256);
        return bytes === undefined
          ? { kind: "unavailable", reason: "missing" }
          : {
              kind: "text",
              text: new TextDecoder().decode(bytes),
              mediaType: "text/html",
              networkPolicy: "https-only",
            };
      },
      "epic.editArtboard": async (request: EpicEditArtboardRequest) => {
        if (request.edit.kind === "set-text-node") {
          const saved = bytesBySha.get(request.servedSha256);
          const { board, response } = await answerTextEdit(
            {
              text: new TextDecoder().decode(saved),
              sha256: request.servedSha256,
            },
            request,
            "retyped-1",
          );
          const bytes = new TextEncoder().encode(board.text);
          bytesBySha.set(board.sha256, bytes);
          // Reported later, as an id written for a comment is.
          pendingStamp = {
            path: request.boardPath,
            sha256: board.sha256,
            bytes,
          };
          return response;
        }
        if (request.edit.kind !== "insert-tid-only") {
          return {
            ok: true as const,
            tid: null,
            sha256After: "c".repeat(64),
            splices: [],
          };
        }
        const current = bytesBySha.get(request.servedSha256);
        if (current === undefined) {
          return {
            ok: false as const,
            reason: "missing",
            detail: "The board being commented on is not served.",
          };
        }
        stampCount += 1;
        const tid = `comment-${String(stampCount)}`;
        const edited = insertTid(
          new TextDecoder().decode(current),
          request.locator,
          tid,
        );
        if (!edited.ok) {
          return {
            ok: false as const,
            reason: edited.reason,
            detail: "The comment id could not be written into the board.",
          };
        }
        const stamped = new TextEncoder().encode(edited.text);
        const sha256After = await sha256Hex(stamped);
        bytesBySha.set(sha256After, stamped);
        // The host reports the rewritten artifact head later; callers drive
        // that arrival through `publishStampedBoardA`.
        pendingStamp = {
          path: request.boardPath,
          sha256: sha256After,
          bytes: stamped,
        };
        return {
          ok: true as const,
          tid,
          sha256After,
          splices: edited.splices,
        };
      },
      // The open records lane is the authoritative source for the seeded
      // threads; this poll only has to answer, not agree with it.
      "epic.listCommentThreads": (_request: ListCommentThreadsRequest) => ({
        threads: [
          ...(epicHandle.store.getState().commentThreads.byArtifactId[
            ARTIFACT_ID
          ] ?? [THREAD_A, THREAD_B]),
        ],
      }),
      "epic.createCommentThread": (request: CreateCommentThreadRequest) => {
        createdCount += 1;
        const threadId =
          createdCount === 1
            ? "thread-posted"
            : `thread-posted-${String(createdCount)}`;
        const anchor = request.anchor;
        if (anchor?.kind === "element") {
          const existing = epicHandle.store.getState().commentThreads
            .byArtifactId[ARTIFACT_ID] ?? [THREAD_A, THREAD_B];
          const thread: CommentThreadWire = {
            threadId,
            resolved: false,
            createdAt: 10 + createdCount,
            comments: [
              {
                commentId: `${threadId}-c1`,
                content: request.content,
                createdAt: 10 + createdCount,
                updatedAt: null,
                author: { userId: "user-1", fallbackHandle: "You" },
              },
            ],
            data: {
              createdByUserId: "user-1",
              anchorKind: "element",
              artboard: anchor.artboard,
              elementId: anchor.elementId,
              label: anchor.label,
            },
          };
          epicHandle.store.setState({
            commentThreads: {
              byArtifactId: { [ARTIFACT_ID]: [...existing, thread] },
            },
          });
        }
        return { threadId, commentId: `${threadId}-c1` };
      },
    },
  });

// `?inPane` draws the canvas in the only pane of the task's split view, read
// from the real canvas store, so a spec can split that pane and close the new
// one.
if (query.has("inPane")) {
  const store = useEpicCanvasStore.getState();
  store.seedEpic(EPIC_ID, { tabId: VIEW_TAB_ID, name: "Play" }, []);
  store.ensureEmptyPaneInTab(VIEW_TAB_ID);
}
const canvasPaneId =
  useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root?.id ?? null;

probeWindow.__playProbe = {
  ready: true,
  splitCanvasPane: () =>
    canvasPaneId === null
      ? null
      : useEpicCanvasStore
          .getState()
          .splitPaneEmptyInTab(VIEW_TAB_ID, canvasPaneId, "horizontal"),
  closeCanvasPane: (paneId) =>
    useEpicCanvasStore.getState().closeCanvasPane(VIEW_TAB_ID, paneId),
  serve: (url) => artifactBridge.serve(url),
  addItemThread: (noteId, threadId) =>
    epicHandle.store.setState((state) => {
      const threads = state.commentThreads.byArtifactId[ARTIFACT_ID] ?? [];
      const thread: CommentThreadWire = {
        ...THREAD_POINT,
        threadId,
        createdAt: 100 + threads.length,
        data: { ...THREAD_POINT.data, x: 0, y: 0, noteId },
      };
      return {
        commentThreads: {
          byArtifactId: { [ARTIFACT_ID]: [...threads, thread] },
        },
      };
    }),
  draftAnchor: () =>
    useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.anchor ?? null,
  addNote: (noteId, note) => canvasStore.addNote(noteId, note),
  addSavingComment: (threadId, on) => {
    const anchor =
      "noteId" in on
        ? {
            kind: "canvas-point" as const,
            page: "page",
            x: 0,
            y: 0,
            label: on.noteId,
            noteId: on.noteId,
          }
        : {
            kind: "element" as const,
            artboard: BOARD_A_PATH,
            elementId: on.elementId,
            label: on.elementId,
          };
    const { kind, ...where } = anchor;
    const content = { type: "doc", content: [] };
    usePendingCommentStore.getState().add({
      request: {
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        artifactType: "canvas",
        content,
        quotedText: "",
        anchor,
        ids: { threadId, commentId: `${threadId}-c1` },
      },
      thread: {
        threadId,
        resolved: false,
        createdAt: 200,
        comments: [],
        data: { createdByUserId: "user-1", anchorKind: kind, ...where },
      },
      draft: {
        tileId: "probe",
        draftId: threadId,
        artifactId: ARTIFACT_ID,
        artifactType: "canvas",
        anchor,
        quotedText: "",
        rect: { x: 0, y: 0, width: 0, height: 0 },
        selection: null,
        retargeted: false,
      },
      status: { state: "saving" },
    });
  },
  addPointThread: () =>
    epicHandle.store.setState((state) => ({
      commentThreads: {
        byArtifactId: {
          [ARTIFACT_ID]: [
            ...(state.commentThreads.byArtifactId[ARTIFACT_ID] ?? []),
            THREAD_POINT,
          ],
        },
      },
    })),
  makeBoardBThreadOlder: () =>
    epicHandle.store.setState({
      commentThreads: {
        byArtifactId: {
          [ARTIFACT_ID]: [THREAD_A, { ...THREAD_B, createdAt: 0 }],
        },
      },
    }),
  seedSidebarPinLayout: () => {
    const wholeThread: CommentThreadWire = {
      threadId: "thread-whole",
      resolved: false,
      createdAt: 1,
      comments: [],
      data: { createdByUserId: "user-1", anchorKind: "artifact" },
    };
    const resolvedFillers: CommentThreadWire[] = Array.from(
      { length: 8 },
      (_unused, index) => ({
        ...elementThread(`thread-resolved-${String(index + 1)}`, BOARD_A_PATH),
        resolved: true,
        createdAt: 3 + index,
      }),
    );
    epicHandle.store.setState({
      commentThreads: {
        byArtifactId: {
          [ARTIFACT_ID]: [
            {
              ...THREAD_B,
              createdAt: 0,
              data: {
                ...THREAD_B.data,
                quotedText: "Board B headline",
              },
            },
            wholeThread,
            { ...THREAD_A, createdAt: 2 },
            ...resolvedFillers,
            {
              ...THREAD_POINT,
              createdAt: 11,
              data: {
                ...THREAD_POINT.data,
                label: "Canvas spacing",
              },
            },
          ],
        },
      },
    });
  },
  addSecondThreadOnBoardA: () =>
    epicHandle.store.setState((state) => ({
      commentThreads: {
        byArtifactId: {
          [ARTIFACT_ID]: [
            ...(state.commentThreads.byArtifactId[ARTIFACT_ID] ?? []),
            THREAD_A_SECOND,
          ],
        },
      },
    })),
  rewriteBoardA: () =>
    epicHandle.store.setState({
      artifacts: {
        byId: {
          [ARTIFACT_ID]: {
            ...artifact,
            head: {
              files: {
                ...files,
                [BOARD_A_PATH]: {
                  sha256: BOARD_A_REWRITTEN_SHA,
                  byteLength: boardARewrittenBytes.length,
                  mediaType: "text/html",
                  status: "local-only",
                },
              },
              capturedAt: 1,
            },
          },
        },
        allIds: [ARTIFACT_ID],
      },
    }),
  holdBoardReloadRead: () => {
    holdBoardReloadRead = true;
    heldBoardReloadReads = 0;
    completedBoardReloadReads = 0;
    heldReadPromise = new Promise<void>((resolve) => {
      releaseHeldRead = () => {
        holdBoardReloadRead = false;
        releaseHeldRead = null;
        heldReadPromise = null;
        resolve();
      };
    });
  },
  isBoardReloadReadHeld: () => holdBoardReloadRead && heldBoardReloadReads > 0,
  releaseBoardReloadRead: () => {
    releaseHeldRead?.();
  },
  isBoardReloadReadComplete: () => completedBoardReloadReads > 0,
  changeStylesheet: () => {
    const current =
      epicHandle.store.getState().artifacts.byId[ARTIFACT_ID] ?? artifact;
    epicHandle.store.setState({
      artifacts: {
        byId: {
          [ARTIFACT_ID]: {
            ...current,
            head: {
              files: {
                ...(current.head?.files ?? files),
                "style.css": {
                  sha256: "e".repeat(64),
                  byteLength: 1,
                  mediaType: "text/css",
                  status: "local-only",
                },
              },
              capturedAt: (current.head?.capturedAt ?? 0) + 1,
            },
          },
        },
        allIds: [ARTIFACT_ID],
      },
    });
  },
  publishStampedBoardA: () => {
    if (pendingStamp === null) return false;
    const stamped = pendingStamp;
    pendingStamp = null;
    const current =
      epicHandle.store.getState().artifacts.byId[ARTIFACT_ID] ?? artifact;
    const currentFiles = current.head?.files ?? files;
    epicHandle.store.setState({
      artifacts: {
        byId: {
          [ARTIFACT_ID]: {
            ...current,
            head: {
              files: {
                ...currentFiles,
                [stamped.path]: {
                  sha256: stamped.sha256,
                  byteLength: stamped.bytes.length,
                  mediaType: "text/html",
                  status: "local-only",
                },
              },
              capturedAt: (current.head?.capturedAt ?? 0) + 1,
            },
          },
        },
        allIds: [ARTIFACT_ID],
      },
    });
    return true;
  },
};

/** Holds the canvas back until the host client has its request context. */
function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const sessionHostClient = useHostClientForHostId(HOST_ID);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready && binding !== null ? (
    <EpicSessionHostClientContext value={sessionHostClient}>
      {props.children}
    </EpicSessionHostClientContext>
  ) : null;
}

/**
 * The rail comments panel, as the app's left panel mounts it: a sibling of
 * the canvas tile, shown while the left-panel store has Comments selected
 * for this tab - which is exactly what a pin click writes
 * (`useActivateCommentThread`). Being outside the tile is the shipped
 * contract the specs lean on: the sidebar stays visible and usable while a
 * board is fullscreen.
 */
function RailCommentsSidebar(): ReactNode {
  const selected = useLeftPanelStore(
    (s) => s.getActivePanelId(VIEW_TAB_ID) === "comments",
  );
  if (!selected) return null;
  return (
    <aside
      aria-label="Comments sidebar"
      style={{ width: "min(340px, 30vw)", flexShrink: 0, overflow: "auto" }}
    >
      <CommentSidebarPanel
        epicId={EPIC_ID}
        activeArtifactId={ARTIFACT_ID}
        activeArtifactType="canvas"
      />
    </aside>
  );
}

function CanvasTile({
  draftOwner,
}: {
  readonly draftOwner: string;
}): ReactNode {
  // The surface shows the store's artifact, so a rewritten file reaches it.
  const shown = useStore(
    epicHandle.store,
    (state) => state.artifacts.byId[ARTIFACT_ID] ?? artifact,
  );
  return (
    <CanvasSelectionProvider
      draftOwner={draftOwner}
      epicId={EPIC_ID}
      artifactId={ARTIFACT_ID}
      artifactTitle={artifact.title}
      artifactType="canvas"
      hostId={HOST_ID}
      viewTabId={VIEW_TAB_ID}
    >
      <CanvasArtifactSurface
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        artifact={shown}
      />
    </CanvasSelectionProvider>
  );
}

function CanvasOrEmptyPane(props: SplitPaneComponentProps): ReactNode {
  return props.pane.id === canvasPaneId ? (
    <CanvasTile draftOwner="play-tile" />
  ) : null;
}

/** The canvas tile, in the task's split view when `?inPane` seeded one. */
function CanvasStage(): ReactNode {
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  if (canvas === undefined) return <CanvasTile draftOwner="play-tile" />;
  return (
    <SplitContainer
      root={canvas.root}
      sizesByGroupId={canvas.sizesByGroupId}
      PaneComponent={CanvasOrEmptyPane}
      onResizeGroup={() => undefined}
    />
  );
}

export function CanvasPlayFixture(): ReactNode {
  return (
    <div style={{ width: "100vw", height: "100vh", display: "flex" }}>
      <RailCommentsSidebar />
      <div data-fixture-pane style={{ flex: 1, minWidth: 0 }}>
        <CanvasStage />
      </div>
      {/* `?twoPanes` shows the canvas twice, side by side, as a split task does. */}
      {query.has("twoPanes") ? (
        <div data-fixture-pane style={{ flex: 1, minWidth: 0 }}>
          <CanvasTile draftOwner="play-tile-second" />
        </div>
      ) : null}
    </div>
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(
  <QueryClientProvider client={queryClient}>
    <RunnerHostProvider runnerHost={runnerHost}>
      <HostRuntimeProvider
        registry={hostRpcRegistry}
        messengerFactory={messengerFactory}
        invalidator={null}
        requestId={null}
        remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
        fallback={<div data-fixture-runtime-fallback />}
      >
        <RequestContext>
          <EpicSessionContext.Provider value={epicHandle}>
            <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
              <TabHostContext.Provider value={HOST_ID}>
                <TooltipProvider>
                  <CanvasArtifactFixtureProvider
                    value={{
                      store: canvasStore,
                      treePath: "canvas-play",
                      user: { name: "You", color: "#14b8a6" },
                      resolveOutsideReference: () => null,
                      readSpan: async (hash, offset, length, signal) => {
                        signal.throwIfAborted();
                        const gate = heldReadPromise;
                        if (
                          holdBoardReloadRead &&
                          gate !== null &&
                          hash !== BOARD_A_SHA &&
                          hash !== BOARD_B_SHA
                        ) {
                          heldBoardReloadReads += 1;
                          await new Promise<void>((resolve, reject) => {
                            const onAbort = () =>
                              reject(
                                signal.reason instanceof Error
                                  ? signal.reason
                                  : new DOMException("Aborted", "AbortError"),
                              );
                            signal.addEventListener("abort", onAbort, {
                              once: true,
                            });
                            void gate.then(() => {
                              signal.removeEventListener("abort", onAbort);
                              resolve();
                            });
                          });
                          signal.throwIfAborted();
                        }
                        const bytes = bytesBySha.get(hash);
                        if (bytes === undefined)
                          return { unavailable: "missing" };
                        if (hash !== BOARD_A_SHA && hash !== BOARD_B_SHA)
                          completedBoardReloadReads += 1;
                        return {
                          bytes: bytes.slice(offset, offset + length),
                          totalBytes: bytes.length,
                          mediaType: "text/html",
                        };
                      },
                    }}
                  >
                    <CanvasPlayFixture />
                  </CanvasArtifactFixtureProvider>
                </TooltipProvider>
              </TabHostContext.Provider>
            </EpicViewTabContext.Provider>
          </EpicSessionContext.Provider>
        </RequestContext>
      </HostRuntimeProvider>
    </RunnerHostProvider>
  </QueryClientProvider>,
);
