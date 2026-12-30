import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { create, useStore } from "zustand";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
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
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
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
import { FileCommentContext } from "@/components/epic-canvas/document-preview/file-comment-context";
import PdfPreview from "@/components/epic-canvas/pdf-preview/pdf-preview";
import PptxPreview from "@/components/epic-canvas/pptx-preview/pptx-preview";
import {
  DEFAULT_LEFT_PANEL_ID,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { CanvasArtifactSurface } from "@/components/canvas-artifact/canvas-artifact-surface";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import type {
  CanvasBoard,
  CanvasLayoutSnapshot,
  CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import { openProofCanvas } from "@/components/canvas-artifact/canvas-proof-fixture";
import {
  FakePeer,
  openOn,
} from "@/components/canvas-artifact/__tests__/canvas-peer-test-support";
import { CanvasArtifactFixtureProvider } from "@/components/canvas-artifact/canvas-surface-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  SplitContainer,
  type SplitPaneComponentProps,
} from "@/components/epic-canvas/canvas/split-container";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { TileFindOwnerBridge } from "@/components/epic-canvas/tile-find/tile-find-owner-bridge";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { answerTextEdit } from "@/components/canvas-artifact/__tests__/canvas-host-edit-test-support";
import type { CanvasRemoteDrag } from "@/components/canvas-artifact/canvas-layout-store";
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
  getOpenEpicRegistry,
  handleHostClients,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { showTiles } from "@/lib/comments/__tests__/comment-tile-test-support";
import { makeSelectActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { DEFAULT_UI_FONT_SIZE } from "@/stores/settings/settings-store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import { buildDeck, buildPdf } from "./harbour-documents";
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
/**
 * `?threeBoards` adds board C to the first page, between A and B in the reading
 * order, and puts board B on a second page.
 */
const THREE_BOARDS = new URLSearchParams(location.search).has("threeBoards");
const BOARD_C_PATH = "boards/c.html";
const BOARD_C_TITLE = "C";
const BOARD_C_SHA = "f".repeat(64);
/** The hashes of the boards as they open, told apart from a board read again. */
const BOARD_SHAS = new Set([BOARD_A_SHA, BOARD_B_SHA, BOARD_C_SHA]);

// `?pictures` gives board A pictures of every kind from one file, a solid
// green 40 x 20 PNG that the spec takes away and brings back.
const WITH_PICTURES = new URLSearchParams(location.search).has("pictures");
const PICTURE_PATH = "assets/plan.png";
const PICTURE_SHA = "e".repeat(64);
const PICTURE_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAI0lEQVR42mNgWBAwMGjU4lGLRy0etXjU4lGLRy0etXjkWAwAyxzuHx5OL9AAAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);
const PICTURE_STYLES = Object.entries({
  pictures: ".linked{background-image:url(plan.png);letter-spacing:3px}",
  plain: ".plain{color:red}",
  imported: ".imported{background-image:url(plan.png)}",
  scripted: ".scripted{background-image:url(plan.png)}",
}).map(([name, text], index) => ({
  path: `assets/${name}.css`,
  sha256: String(index + 1).repeat(64),
  bytes: new TextEncoder().encode(text),
}));
const PICTURE_HEAD = `<link rel="stylesheet" href="../assets/pictures.css"><link rel="stylesheet" href="../assets/plain.css"><style id="plain-styles">.unused{color:red}</style><style id="scripted-styles">@import url(../assets/scripted.css);</style><style>@import url(../assets/imported.css);.unused{background:url(../assets/plan.png) center/cover no-repeat}</style><style>.media{display:none}@media (min-width:1px){.media{display:inline-block;background-image:url(../assets/plan.png)}}.border{box-sizing:border-box;border:5px solid transparent;border-image:url(../assets/plan.png) 5 fill stretch}.mask{background:rgb(0,160,80);mask-image:url(../assets/plan.png)}.variable{--picture:url(../assets/plan.png);background-image:var(--picture)}.list{margin:0;padding:0;overflow:hidden;font-size:20px;line-height:20px;list-style:inside url(../assets/plan.png)}.bg,.before::before,.after::after{display:inline-block;width:20px;height:20px}.before::before,.after::after{content:"";background-image:url(../assets/plan.png)}.sheet{background-image:url(../assets/plan.png)}.several{background-image:linear-gradient(transparent,transparent),url(../assets/plan.png)}.tokens{--picture:url(../assets/plan.png);background:var(--picture) center/cover no-repeat;background-color:rgb(1,2,3)}.spaced{--gap:4px;margin:var(--gap);margin-left:9px;background-image:url(../assets/plan.png)}.shorthand{--at:center;background:url(../assets/plan.png) var(--at)}:root{--plan:url(../assets/plan.png)}.root{background-image:var(--plan)}</style>`;
const PICTURE_BODY = `<div id="pictures" style="position:absolute;top:40px;left:16px;width:200px;font-size:16px;line-height:24px"><div><img id="large" data-tid="large" src="../assets/plan.png" width="200" height="60" alt=""></div><div style="width:200px"><img id="cover" src="../assets/plan.png" alt="" style="display:block;width:100%;height:40px;object-fit:cover"></div><div id="line">Icon <img id="icon" src="../assets/plan.png?icon" width="24" height="24" alt=""> in a line</div><div id="backgrounds"><i class="bg" id="inline" style="background-image:url(../assets/plan.png)"></i> <i class="bg sheet" id="sheet"></i> <i class="bg linked" id="linked"></i> <i class="bg several" id="several"></i> <i class="before" id="before"></i> <i class="after" id="after"></i> <i class="bg media" id="media"></i> <i class="bg border" id="border"></i> <i class="bg mask" id="mask"></i> <i class="bg variable" id="variable"></i> <i class="bg tokens" id="tokens"></i> <i class="bg spaced" id="spaced"></i> <i class="bg shorthand" id="shorthand"></i> <i class="bg root" id="root"></i> <ul class="bg list" id="list"><li></li></ul> <i class="bg imported" id="imported"></i> <i class="bg scripted" id="scripted"></i></div><div><img id="set" srcset="../assets/plan.png 1x" width="200" height="60" alt=""></div><div><img id="free" src="../assets/plan.png" alt="Company logo"> <img id="named" src="../assets/plan.png" width="24" height="24" alt="Logo"></div></div>`;
// Elements that are not in the board's file, and a rule that is in no HTML.
const PICTURE_SCRIPT = `(function(){var made=document.createElement('i');made.id='made';made.className='bg sheet';document.getElementById('backgrounds').append(' ',made);var picture=new Image(120,40);picture.id='madeimage';picture.alt='';picture.style.display='block';picture.src='../assets/plan.png';document.getElementById('pictures').lastElementChild.before(picture);document.styleSheets[document.styleSheets.length-1].insertRule('.off{background-image:none!important}',0);document.getElementById('scripted-styles').sheet.insertRule('.scripted{letter-spacing:5px}',1);})();`;
type PictureState = "away" | "missing" | "broken" | "held" | "there";
/** Pictures that no board shows by itself, each a file of its own. */
const MANY_PICTURES = Object.fromEntries(
  Array.from({ length: 40 }, (_, index) => [
    `assets/many-${index}.png`,
    `f${String(index).padStart(63, "0")}`,
  ]),
);
const PICTURE_SHAS = new Set([PICTURE_SHA, ...Object.values(MANY_PICTURES)]);
let heldPictures: { readonly sha256: string; readonly release: () => void }[] =
  [];
let pictureState: PictureState = "away";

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
  const isPictured = WITH_PICTURES && withControls;
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}body{font:20px sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;height:100vh}.popup{display:none}.popup.open{display:block}</style>${isPictured ? PICTURE_HEAD : ""}</head><body>${isPictured ? PICTURE_BODY : ""}${controls}${mockControls}<div><div data-tid="name">${name}</div><div data-tid="token"></div>${anchor}</div><script>document.querySelector('[data-tid="token"]').textContent = String(Math.random());${mockScript}${isPictured ? PICTURE_SCRIPT : ""}</script></body></html>`;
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
  /** Opens or closes the comments panel at the canvas's left. */
  readonly showCommentsSidebar: (shown: boolean) => void;
  /** Adds the canvas-point thread (`THREAD_POINT`) to the epic's threads. */
  readonly addPointThread: () => void;
  /**
   * Adds a thread on a drawn item, saved at board A's top left corner, which
   * is where its pin would be if it did not go by the item.
   */
  readonly addItemThread: (noteId: string, threadId: string) => void;
  /** What the open new-comment box is anchored to, or null with none open. */
  readonly draftAnchor: () => unknown;
  readonly removeNote: (noteId: string) => void;
  readonly refuseNextCreate: () => void;
  /** Takes board A's file away, its place in the layout kept. */
  readonly removeBoardAFile: () => void;
  /** With `?teammate`, someone else takes board A off the layout. */
  readonly removeBoardAEntry: () => void;
  /** Puts an item on the canvas, as an agent's write of one does. */
  readonly addNote: (noteId: string, note: CanvasNote) => void;
  /**
   * With `?teammate`, someone else changes these of the boards named, and the
   * reading order.
   */
  readonly changeAsTeammate: (change: {
    readonly boards: Readonly<Record<string, Partial<CanvasBoard>>>;
    readonly order: readonly string[];
  }) => void;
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
  /** Keeps the computer's answer about the next id written into a board. */
  readonly holdNextIdWrite: () => void;
  /** True once an id asked for is waiting on its answer. */
  readonly isIdWriteHeld: () => boolean;
  /** Answers it as a computer does whose file has changed under the request. */
  readonly refuseHeldIdWrite: () => void;
  /** Writes it after all, and says so. */
  readonly answerHeldIdWrite: () => void;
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
  /** Whether board A's picture can be had (`?pictures` only). */
  readonly setPicture: (state: PictureState) => void;
  /** How many pictures wait to be read while the state is "held". */
  readonly heldPictures: () => number;
  /** Board A's file as it was served first, and as the last edit saved it. */
  readonly boardASources: () => {
    readonly first: string;
    readonly now: string;
  };
  /** With `?teammate`, someone else is dragging these; none, and they let go. */
  readonly dragAsTeammate: (items: CanvasRemoteDrag["items"]) => void;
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
const boardCBytes = new TextEncoder().encode(
  boardHtml(BOARD_C_TITLE, null, false),
);
const BOARD_A_REWRITTEN_SHA = "d".repeat(64);
const boardARewrittenBytes = new TextEncoder().encode(
  boardHtml("A2", { href: "b.html?step=2", label: "Go to B" }, true),
);
const bytesBySha = new Map<string, Uint8Array>([
  [BOARD_A_SHA, boardABytes],
  [BOARD_B_SHA, boardBBytes],
  [BOARD_C_SHA, boardCBytes],
  [BOARD_A_REWRITTEN_SHA, boardARewrittenBytes],
  ...PICTURE_STYLES.map(({ sha256, bytes }) => [sha256, bytes] as const),
]);
let stampCount = 0;
let createdCount = 0;
let refusesNextCreate = false;
let holdsNextIdWrite = false;
let answerIdWrite: ((refused: boolean) => void) | null = null;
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
  ...(THREE_BOARDS
    ? {
        [BOARD_C_PATH]: {
          sha256: BOARD_C_SHA,
          byteLength: boardCBytes.length,
          mediaType: "text/html",
          status: "local-only" as const,
        },
      }
    : {}),
  ...(WITH_PICTURES
    ? {
        ...Object.fromEntries(
          Object.entries({
            [PICTURE_PATH]: PICTURE_SHA,
            ...MANY_PICTURES,
          }).map(([path, sha256]) => [
            path,
            {
              sha256,
              byteLength: PICTURE_BYTES.length,
              mediaType: "image/png",
              status: "local-only" as const,
            },
          ]),
        ),
        ...Object.fromEntries(
          PICTURE_STYLES.map(({ path, sha256, bytes }) => [
            path,
            {
              sha256,
              byteLength: bytes.length,
              mediaType: "text/css",
              status: "local-only" as const,
            },
          ]),
        ),
      }
    : {}),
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
const TABS = query.has("tabs");
// `?rowTitle` puts a title over the row of boards where an agent puts one, 150
// canvas pixels above them, and sizes text as the app does: the tools bar it
// has to open clear of is sized in rem.
const rowTitle = query.has("rowTitle");
if (rowTitle)
  document.documentElement.style.fontSize = `${String(DEFAULT_UI_FONT_SIZE)}px`;

// `?twoPages` puts board B on a second page, as `?threeBoards` does.
const twoPages = query.has("twoPages") || THREE_BOARDS;
const canvasLayout: CanvasLayoutSnapshot = {
  v: 1,
  title: "Play",
  pages: [
    { id: "page", name: "Page", pos: "0" },
    ...(twoPages ? [{ id: "page-2", name: "Page 2", pos: "1" }] : []),
  ],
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
      page: twoPages ? "page-2" : "page",
      pos: "1",
    },
    ...(THREE_BOARDS
      ? {
          [BOARD_C_PATH]: {
            x: 900,
            y: 0,
            w: 640,
            h: 420,
            title: BOARD_C_TITLE,
            page: "page",
            pos: "1",
          },
        }
      : {}),
  },
  notes: rowTitle
    ? { "row-title": { type: "title", x: 0, y: -150, text: "Sign-up flow" } }
    : {},
  order: THREE_BOARDS
    ? [BOARD_A_PATH, BOARD_C_PATH, BOARD_B_PATH]
    : [BOARD_A_PATH, BOARD_B_PATH],
  extra: {},
};

// `?teammate` opens the canvas on a peer the probe speaks for, so that a spec
// can have someone else drag an item. `?threeBoards` does too: its cases go on
// to have the boards reordered.
const teammate =
  query.has("teammate") || THREE_BOARDS ? new FakePeer(1, "teammate") : null;
/** The canvas as the teammate has last sent it, and how often they have. */
let teammateLayout = canvasLayout;
let teammatePosition = 1;

const canvasStore =
  teammate === null
    ? openProofCanvas(ARTIFACT_ID, canvasLayout)
    : openOn(teammate, {
        epicId: "canvas-proof",
        artifactId: ARTIFACT_ID,
        first: canvasLayout,
        position: teammatePosition,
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
// With `?savesInBackground` it posts at `@1.4`, where the box closes at the
// press and a comment that is refused is edited from its card.
const SAVES_IN_BACKGROUND = new URLSearchParams(location.search).has(
  "savesInBackground",
);
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createCommentThread": { major: 1, minor: SAVES_IN_BACKGROUND ? 4 : 3 },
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
  readonly workerServing = null;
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
  // A canvas tile draws only in the desktop or the mobile app.
  TABS ? { menu: { platform: "linux" } } : {},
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
        if (holdsNextIdWrite) {
          holdsNextIdWrite = false;
          const refused = await new Promise<boolean>((answer) => {
            answerIdWrite = answer;
          });
          if (refused)
            return {
              ok: false as const,
              reason: "stale",
              detail: "The board changed.",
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
        if (refusesNextCreate) {
          refusesNextCreate = false;
          const refusal = new HostRpcError({
            code: "E_INVALID_ARGUMENT",
            message: "The comment could not be saved.",
            requestId: "refused",
            method: "epic.createCommentThread",
            fatalDetails: null,
          });
          // The computer's own answer: nothing was saved.
          markTargetAnswer(refusal);
          throw refusal;
        }
        createdCount += 1;
        const threadId =
          request.ids?.threadId ??
          (createdCount === 1
            ? "thread-posted"
            : `thread-posted-${String(createdCount)}`);
        const commentId = request.ids?.commentId ?? `${threadId}-c1`;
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
                commentId,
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
        return { threadId, commentId };
      },
    },
  });

// `?tabs` draws the task's panes as the app does, each with its tab strip: two
// views of the canvas as tabs of one pane, and a third in a pane beside it. The
// task can be left for another. Alt+1 and Alt+2 (the first pane's tabs) and
// Alt+3 (the task) stand for the app's own shortcuts, heard as it hears them.
function canvasTileRef(instanceId: string, name: string): EpicCanvasTileRef {
  return {
    id: ARTIFACT_ID,
    instanceId,
    type: "canvas",
    name,
    hostId: HOST_ID,
  };
}
if (TABS) {
  const first = canvasTileRef("play-tile", "First");
  const behind = canvasTileRef("play-tile-behind", "Behind");
  const beside = canvasTileRef("play-tile-beside", "Beside");
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC_ID, name: "Play" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        activePaneId: "pane-first",
        root: {
          kind: "group",
          id: "split",
          direction: "horizontal",
          children: [
            {
              kind: "pane",
              id: "pane-first",
              tabInstanceIds: [first.instanceId, behind.instanceId],
              activeTabId: first.instanceId,
              previewTabId: null,
              activationHistory: [first.instanceId, behind.instanceId],
            },
            {
              kind: "pane",
              id: "pane-beside",
              tabInstanceIds: [beside.instanceId],
              activeTabId: beside.instanceId,
              previewTabId: null,
              activationHistory: [beside.instanceId],
            },
          ],
        },
        tilesByInstanceId: {
          [first.instanceId]: first,
          [behind.instanceId]: behind,
          [beside.instanceId]: beside,
        },
        sizesByGroupId: { split: [0.5, 0.5] },
      },
    },
  });
  epicHandle.store.setState({
    permissionRole: "owner",
    artifactRecordMode: WHOLE_LIST_MODE,
    artifactRecordDisplayMode: WHOLE_LIST_MODE,
  });
}
const useTaskShown = create(() => ({ shown: true }));
window.addEventListener(
  "keydown",
  (event) => {
    if (!TABS || !event.altKey) return;
    if (event.code === "Digit3")
      useTaskShown.setState(({ shown }) => ({ shown: !shown }));
    else if (event.code === "Digit1" || event.code === "Digit2")
      useEpicCanvasStore
        .getState()
        .setActiveTileTab(
          VIEW_TAB_ID,
          "pane-first",
          event.code === "Digit1" ? "play-tile" : "play-tile-behind",
        );
  },
  true,
);

// `?inPane` draws the canvas in the only pane of the task's split view, read
// from the real canvas store, so a spec can split that pane and close the new
// one.
if (query.has("inPane")) {
  const store = useEpicCanvasStore.getState();
  store.seedEpic(EPIC_ID, { tabId: VIEW_TAB_ID, name: "Play" }, []);
  store.ensureEmptyPaneInTab(VIEW_TAB_ID);
}
/** The canvas tiles the fixture draws outside a split view. */
const TILES = query.has("twoPanes")
  ? ["play-tile", "play-tile-second"]
  : ["play-tile"];
function putInFront(tileInstanceId: string): void {
  if (!query.has("inPane")) showTiles(VIEW_TAB_ID, TILES, tileInstanceId);
}
if (query.has("inPane")) {
  useEpicCanvasStore.getState().openTileInTab(VIEW_TAB_ID, {
    id: ARTIFACT_ID,
    instanceId: "play-tile",
    type: "canvas",
    name: "Play",
    hostId: HOST_ID,
  });
} else if (!TABS) {
  putInFront("play-tile");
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
  showCommentsSidebar: (shown) =>
    useLeftPanelStore
      .getState()
      .setActivePanelId(
        VIEW_TAB_ID,
        shown ? "comments" : DEFAULT_LEFT_PANEL_ID,
      ),
  setPicture: (state) => {
    pictureState = state;
    if (state === "held") return;
    const held = heldPictures;
    heldPictures = [];
    for (const { release } of held) release();
  },
  heldPictures: () => new Set(heldPictures.map(({ sha256 }) => sha256)).size,
  boardASources: () => {
    const head = epicHandle.store.getState().artifacts.byId[ARTIFACT_ID]?.head;
    const saved = bytesBySha.get(head?.files[BOARD_A_PATH]?.sha256 ?? "");
    return { first: BOARD_A_HTML, now: new TextDecoder().decode(saved) };
  },
  serve: (url) => artifactBridge.serve(url),
  dragAsTeammate: (items) =>
    teammate?.last.drag({
      page: "page",
      user: { name: "Grace", color: "#445566" },
      items,
    }),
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
  changeAsTeammate: ({ boards, order }) => {
    teammateLayout = {
      ...teammateLayout,
      boards: Object.fromEntries(
        Object.entries(teammateLayout.boards).map(([path, board]) => [
          path,
          { ...board, ...boards[path] },
        ]),
      ),
      order: [...order],
    };
    teammatePosition += 1;
    teammate?.last.snapshot(teammateLayout, teammatePosition, 0);
  },
  removeNote: (noteId) => canvasStore.removeNotes([noteId]),
  removeBoardAFile: () =>
    epicHandle.store.setState({
      artifacts: {
        byId: {
          [ARTIFACT_ID]: {
            ...artifact,
            head: {
              files: Object.fromEntries(
                Object.entries(files).filter(([path]) => path !== BOARD_A_PATH),
              ),
              capturedAt: 1,
            },
          },
        },
        allIds: [ARTIFACT_ID],
      },
    }),
  removeBoardAEntry: () =>
    teammate?.last.snapshot(
      {
        ...canvasLayout,
        boards: Object.fromEntries(
          Object.entries(canvasLayout.boards).filter(
            ([path]) => path !== BOARD_A_PATH,
          ),
        ),
        order: canvasLayout.order.filter((path) => path !== BOARD_A_PATH),
      },
      2,
      0,
    ),
  refuseNextCreate: () => {
    refusesNextCreate = true;
  },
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
  holdNextIdWrite: () => {
    holdsNextIdWrite = true;
  },
  isIdWriteHeld: () => answerIdWrite !== null,
  refuseHeldIdWrite: () => {
    answerIdWrite?.(true);
    answerIdWrite = null;
  },
  answerHeldIdWrite: () => {
    answerIdWrite?.(false);
    answerIdWrite = null;
  },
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

async function readPicture(sha256: string, offset: number, length: number) {
  if (pictureState === "held")
    await new Promise<void>((release) => {
      heldPictures.push({ sha256, release });
    });
  if (pictureState === "away")
    throw new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "the computer could not be reached",
      requestId: "picture",
      method: "epic.readArtifactObject",
      fatalDetails: null,
    });
  if (pictureState === "missing") return { unavailable: "missing" as const };
  return {
    bytes: (pictureState === "broken"
      ? new Uint8Array(PICTURE_BYTES.length)
      : PICTURE_BYTES
    ).slice(offset, offset + length),
    totalBytes: PICTURE_BYTES.length,
    mediaType: "image/png",
  };
}

/** Holds the canvas back until the host client has its request context. */
function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const sessionHostClient = useHostClientForHostId(HOST_ID);
  const [ready, setReady] = useState(false);
  // A comment saved in the background goes out through the task's registered
  // session, with its own client.
  useEffect(() => {
    if (!SAVES_IN_BACKGROUND || !ready || sessionHostClient === null) return;
    getOpenEpicRegistry().acquireMounted(EPIC_ID, () => epicHandle);
    handleHostIds.set(epicHandle, HOST_ID);
    handleHostClients.set(epicHandle, sessionHostClient);
    epicHandle.store.setState({ hostTransportStatus: "open" });
  }, [ready, sessionHostClient]);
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

const selectFrontTile = makeSelectActiveTileRef(VIEW_TAB_ID);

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
  const front = useEpicCanvasStore(selectFrontTile);
  if (!selected) return null;
  return (
    <aside
      aria-label="Comments sidebar"
      style={{ width: "min(340px, 30vw)", flexShrink: 0, overflow: "auto" }}
    >
      <CommentSidebarPanel
        epicId={EPIC_ID}
        viewTabId={VIEW_TAB_ID}
        tileInstanceId={front?.instanceId ?? "play-tile"}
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
    // A press puts its pane in front, as it does in the app.
    <div
      style={{ display: "contents" }}
      onPointerDownCapture={() => putInFront(draftOwner)}
    >
      <TileFindContext
        value={{
          tileInstanceId: draftOwner,
          registerAdapter: () => () => undefined,
        }}
      >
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
      </TileFindContext>
    </div>
  );
}

// `?document=pdf` or `pptx` shows that viewer in place of the canvas, over a
// document of three pages that takes comments.
const DOCUMENT_VIEWERS = {
  pdf: { Viewer: PdfPreview, build: buildPdf },
  pptx: { Viewer: PptxPreview, build: buildDeck },
};
const DOCUMENT_LINES = [
  "A harbour by the wall.",
  "Nothing to see here.",
  "The last harbour.",
];

function DocumentTile(props: { readonly kind: "pdf" | "pptx" }): ReactNode {
  const { Viewer, build } = DOCUMENT_VIEWERS[props.kind];
  const [url] = useState(() =>
    URL.createObjectURL(new Blob([build(DOCUMENT_LINES).slice().buffer])),
  );
  return (
    <FileCommentContext
      value={{
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        viewTabId: VIEW_TAB_ID,
        tileId: "play-tile",
        sha256: "c".repeat(64),
      }}
    >
      <Viewer
        url={url}
        fileName={`harbour.${props.kind}`}
        compact={false}
        toolbarActions={null}
        onRenderFailure={() => undefined}
      />
    </FileCommentContext>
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
  const documentKind = query.get("document");
  if (documentKind === "pdf" || documentKind === "pptx")
    return <DocumentTile kind={documentKind} />;
  if (!query.has("inPane") || canvas === undefined)
    return <CanvasTile draftOwner="play-tile" />;
  return (
    <SplitContainer
      root={canvas.root}
      sizesByGroupId={canvas.sizesByGroupId}
      PaneComponent={CanvasOrEmptyPane}
      onResizeGroup={(groupId, sizes) =>
        useEpicCanvasStore
          .getState()
          .resizeSplitInTab(VIEW_TAB_ID, groupId, sizes)
      }
    />
  );
}

// These bring in every kind of tile there is. Only `?tabs` draws them, so every
// other test's page loads without them.
const TabGroupView = lazy(async () => {
  const { TabGroupView } =
    await import("@/components/epic-canvas/canvas/tab-group-view");
  return { default: TabGroupView };
});
const NotificationsBell = lazy(async () => {
  const { NotificationsBell } =
    await import("@/components/notifications/notifications-bell");
  return { default: NotificationsBell };
});

function TaskPane(props: SplitPaneComponentProps): ReactNode {
  return (
    <section
      data-testid={props.pane.id}
      className="relative flex h-full min-h-0 flex-col"
    >
      <TabGroupView epicId={EPIC_ID} tabId={VIEW_TAB_ID} pane={props.pane} />
    </section>
  );
}

// `?tabs&overlays` adds what covers a task without leaving it, the bell's
// notifications and a dialog, and the settings page. The app's own bridge tells
// the tiles of them, by the route and by what is open.
const overlaysRouter = query.has("overlays") ? createOverlaysRouter() : null;

function createOverlaysRouter() {
  const rootRoute = createRootRoute({ component: CanvasPlayFixture });
  const at = (path: string) =>
    createRoute({ getParentRoute: () => rootRoute, path });
  return createRouter({
    routeTree: rootRoute.addChildren([at("/"), at("/settings")]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function Overlays(): ReactNode {
  return (
    <>
      <button
        type="button"
        onClick={() => overlaysRouter?.history.push("/settings")}
      >
        Settings
      </button>
      <Dialog>
        <DialogTrigger asChild>
          <button type="button">Open dialog</button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Over the task</DialogTitle>
        </DialogContent>
      </Dialog>
      <NotificationsBell />
      <TileFindOwnerBridge />
    </>
  );
}

/** The task's split view, and the way to another task and back. */
function TaskStage(): ReactNode {
  const shown = useTaskShown((state) => state.shown);
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  // `?dock` puts the comment box in a dock under the page, as a phone does.
  const [dock, setDock] = useState<HTMLElement | null>(null);
  if (canvas === undefined) return null;
  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <header style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          onClick={() => useTaskShown.setState({ shown: false })}
        >
          Other task
        </button>
        <button
          type="button"
          onClick={() => {
            useTaskShown.setState({ shown: true });
            overlaysRouter?.history.push("/");
          }}
        >
          This task
        </button>
        {overlaysRouter === null ? null : <Overlays />}
      </header>
      <div
        className={shown ? "relative min-h-0 flex-1" : "hidden"}
        data-fixture-task
      >
        <SurfacePresentationBoundary visible={shown} focused={shown}>
          <TileDockContext value={dock}>
            <SplitContainer
              root={canvas.root}
              sizesByGroupId={canvas.sizesByGroupId}
              PaneComponent={TaskPane}
              onResizeGroup={() => undefined}
            />
          </TileDockContext>
        </SurfacePresentationBoundary>
      </div>
      {query.has("dock") ? <div ref={setDock} data-fixture-dock /> : null}
    </div>
  );
}

export function CanvasPlayFixture(): ReactNode {
  if (TABS)
    return (
      <div style={{ width: "100vw", height: "100vh" }}>
        <Suspense fallback={null}>
          <TaskStage />
        </Suspense>
      </div>
    );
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
                        if (PICTURE_SHAS.has(hash))
                          return readPicture(hash, offset, length);
                        const gate = heldReadPromise;
                        if (
                          holdBoardReloadRead &&
                          gate !== null &&
                          !BOARD_SHAS.has(hash)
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
                        if (!BOARD_SHAS.has(hash))
                          completedBoardReloadReads += 1;
                        return {
                          bytes: bytes.slice(offset, offset + length),
                          totalBytes: bytes.length,
                          mediaType: "text/html",
                        };
                      },
                    }}
                  >
                    {overlaysRouter === null ? (
                      <CanvasPlayFixture />
                    ) : (
                      <RouterProvider router={overlaysRouter} />
                    )}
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
