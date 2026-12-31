import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { useStore } from "zustand";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { EpicReadArtifactObjectRequest } from "@traycer/protocol/host/epic/artifact-objects";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  SandboxArtifactBridge,
  SandboxArtifactCancel,
  SandboxArtifactOriginParts,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import {
  NO_OUTSIDE_REFERENCE,
  type ArtifactManifest,
  type ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { parseArtifactAddress } from "@/lib/sandbox/artifact-serving/artifact-address";
import { CanvasArtifactSurface } from "@/components/canvas-artifact/canvas-artifact-surface";
import { CanvasSelectionProvider } from "@/components/canvas-artifact/canvas-selection-provider";
import { openProofCanvas } from "@/components/canvas-artifact/canvas-proof-fixture";
import { CanvasArtifactFixtureProvider } from "@/components/canvas-artifact/canvas-surface-context";
import { HtmlArtifactCommentSurface } from "@/components/html-artifact/html-artifact-comment-surface";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import { useLandingImageFetcher } from "@/hooks/composer/use-landing-image-fetcher";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The canvas of `canvas-selection.tsx` as a person sends from it: in a pane with
 * a panel on each side, over a task with one bot, the desktop's window capture
 * standing in as a bridge, and the composer's card for what arrives.
 *
 * `?scrolls` gives the first board a page that scrolls. `?page` shows that page
 * in the pane as an HTML artifact, in the canvas's place. `?named` gives the
 * page's element an id in its file, and `?listed` gives the first board a page
 * whose element is in a list that scrolls. `?rows` and `?drawing` give it a list
 * under a block of the page, holding a row or a drawing with a shape, and
 * `?spilling` one whose shape is painted outside its box. `?badge` gives it a
 * page that scrolls, whose element a clip leaves a triangle of. `?nested` gives
 * it a shape in a drawing in a drawing, `?stroke` a level line painted under its
 * drawing, and `?boxed` an element placed outside the box around it. The HTML
 * artifact is one tab of two, the other a plain colour.
 */
const EPIC_ID = "send-epic";
const ARTIFACT_ID = "send-artifact";
const VIEW_TAB_ID = "send-view";
const HOST_ID = "send-host";
const CHAT_ID = "send-chat";

/** Two boards that look alike, far enough apart that the pane shows one. */
const BOARDS = [
  { name: "first", x: 0, sha: "a".repeat(64) },
  { name: "lookalike", x: 2000, sha: "b".repeat(64) },
];
const pathOf = (name: string): string => `boards/${name}.html`;

const QUERY = new URLSearchParams(window.location.search);
const SHOWS_PAGE = QUERY.has("page");
const PAGE_STYLE = `html,body{margin:0}body{height:2000px;font:14px sans-serif;background:#111111;color:#eee}section{background:#00aa77}aside{background:#885522}`;
const NAMED = QUERY.has("named") ? ' data-tid="profiles"' : "";
/** A page that scrolls, its element one plain colour and a block of another. */
const scrollingPage = (
  elementTop: number,
  blockTop: number,
  revision: number,
): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_STYLE}section,aside{position:absolute;left:100px;width:583px;height:200px}section{top:${String(elementTop)}px}aside{top:${String(blockTop)}px}</style></head><body data-revision="${String(revision)}"><section aria-label="Profiles"${NAMED}>Profiles</section><aside aria-label="Billing">Billing</aside></body></html>`;
/** A scroll by 220px brings the block to where the element was. */
const SCROLLING_PAGE = scrollingPage(256, 476, 1);
const SCROLLING_PAGE_SHA = "c".repeat(64);
/** What someone else saves over it: the element higher, the block where it was. */
const NEWER_PAGE = scrollingPage(36, 256, 2);
const NEWER_PAGE_SHA = "e".repeat(64);
/** The element in a list of the page's own, with the block under it there. */
const LISTED_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_STYLE}div{position:absolute;left:100px;top:256px;width:583px;height:200px;overflow:auto}section{height:200px}aside{height:400px}</style></head><body><div data-list><section aria-label="Profiles">Profiles</section><aside aria-label="Billing">Billing</aside></div></body></html>`;

interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}
interface Capture {
  readonly rect: CanvasBox;
  readonly base64: string;
}
interface SendProbe {
  /** Answers one request for a mounted board file, as a native handler would. */
  readonly serve: (url: string) => Promise<ServedFile>;
  /** Every picture the app has asked the window for. */
  readonly captures: () => readonly Capture[];
  /** Someone else saves the first board, as `NEWER_PAGE`. */
  readonly saveByAnother: () => void;
  /** The cards in the bot's message box, and the board each is about. */
  readonly cards: () => readonly {
    readonly imageHash: string | null;
    readonly board: string | null;
  }[];
}
interface ProbeWindow extends Window {
  /** The spec's: the real composited pixels of a rectangle of the page. */
  __photograph?: (rect: CanvasBox) => Promise<string>;
  __sendProbe?: SendProbe;
}
const probeWindow: ProbeWindow = window;

/** A list of the page's own, under a block that is nothing of the list's. */
const underBlock = (held: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{font:14px sans-serif;background:#111111;color:#eee}.above{position:absolute;left:100px;top:56px;width:583px;height:200px;background:#885522}.list{position:absolute;left:100px;top:256px;width:583px;height:200px;overflow:auto}section{height:180px;background:#00aa77}</style></head><body><div class="above"></div><div class="list">${held}</div></body></html>`;
/** The element is a row of the list. */
const ROW_PAGE = underBlock(
  `<section aria-label="Profiles">Profiles</section><div style="height:400px;background:#333366"></div>`,
);
/** The element is a shape in a drawing that the list holds. */
const DRAWING_PAGE = underBlock(
  `<svg width="583" height="700" style="display:block;background:#333366"><rect data-tid="profiles" y="20" width="583" height="100" fill="#00aa77"/></svg>`,
);

/** The element is a shape that its drawing paints under its own box. */
const SPILLING_PAGE = underBlock(
  `<svg width="100" height="50" style="display:block;overflow:visible"><rect data-tid="profiles" y="100" width="583" height="100" fill="#00aa77"/></svg>`,
);

/** The element is a triangle: its box's top left half, by a clip. */
const BADGE_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_STYLE}section{position:absolute;left:100px;top:476px;width:200px;height:200px;clip-path:polygon(0 0,100% 0,0 100%)}</style></head><body><section data-tid="badge" aria-label="Badge"></section></body></html>`;

const plainPage = (held: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{background:#111111}svg{display:block}</style></head><body>${held}</body></html>`;
/** The element is a shape in a drawing that lies in another. */
const NESTED_PAGE = plainPage(
  `<svg width="583" height="500" style="position:absolute;left:100px;top:56px;overflow:hidden;background:#885522"><svg id="inner" y="300" width="583" height="100" viewBox="0 0 583 100" style="overflow:hidden"><rect data-tid="profiles" width="583" height="100" fill="#00aa77"/></svg></svg>`,
);
/** The element is a level line, a box of no height, painted under its drawing. */
const STROKE_PAGE = plainPage(
  `<svg width="100" height="50" style="position:absolute;left:100px;top:256px;overflow:visible"><line data-tid="profiles" x1="0" y1="150" x2="500" y2="150" stroke="#00aa77" stroke-width="20"/></svg>`,
);
/** The element is placed under the box around it, which does not clip. */
const BOXED_PAGE = plainPage(
  `<div style="position:absolute;left:100px;top:56px;width:583px;height:200px"><section data-tid="profiles" style="position:absolute;top:200px;width:583px;height:200px;background:#00aa77"></section></div>`,
);

/** The first board's page where the address asks for one of its own. */
const FIRST_BOARD_PAGES: ReadonlyArray<readonly [string, string]> = [
  ["scrolls", SCROLLING_PAGE],
  ["listed", LISTED_PAGE],
  ["rows", ROW_PAGE],
  ["drawing", DRAWING_PAGE],
  ["spilling", SPILLING_PAGE],
  ["badge", BADGE_PAGE],
  ["nested", NESTED_PAGE],
  ["stroke", STROKE_PAGE],
  ["boxed", BOXED_PAGE],
];

/** Alike but for a small line at the foot. */
function boardHtml(name: string): string {
  const own = FIRST_BOARD_PAGES.find(([query]) => QUERY.has(query));
  if (name === "first" && own !== undefined) return own[1];
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{font:14px sans-serif;background:#111;color:#eee}section{position:absolute;left:238px;top:256px;width:583px;height:200px;box-sizing:border-box;padding:16px;border:1px solid #333}footer{position:absolute;left:24px;bottom:8px}</style></head><body><section aria-label="Profiles">Profiles</section><footer>${name}</footer></body></html>`;
}

const htmlBySha = new Map([
  ...BOARDS.map((board) => [board.sha, boardHtml(board.name)] as const),
  [SCROLLING_PAGE_SHA, SCROLLING_PAGE] as const,
]);
const readSpan: ArtifactReadSpan = (hash, offset, length, signal) => {
  signal.throwIfAborted();
  const html = htmlBySha.get(hash);
  if (html === undefined) return Promise.resolve({ unavailable: "missing" });
  const bytes = new TextEncoder().encode(html);
  return Promise.resolve({
    bytes: bytes.slice(offset, offset + length),
    totalBytes: bytes.length,
    mediaType: "text/html",
  });
};
/** The HTML artifact's one file. */
const PAGE_MANIFEST: ArtifactManifest = {
  files: {
    "index.html": {
      sha256: SCROLLING_PAGE_SHA,
      byteLength: new TextEncoder().encode(SCROLLING_PAGE).length,
      mediaType: "text/html",
      status: "local-only",
    },
  },
};
const files: Record<string, ArtifactObjectRef> = Object.fromEntries(
  BOARDS.map((board) => [
    pathOf(board.name),
    {
      sha256: board.sha,
      byteLength: new TextEncoder().encode(boardHtml(board.name)).length,
      mediaType: "text/html",
      status: "local-only",
    },
  ]),
);
const artifact: ArtifactProjection = {
  id: ARTIFACT_ID,
  kind: SHOWS_PAGE ? "html" : "canvas",
  title: "Sign-ins",
  layout: "folder",
  folderName: "canvas-selection",
  parentId: null,
  artifactRoomId: "selection-room",
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: false,
  head: { files, capturedAt: 0 },
};

const canvasStore = openProofCanvas(ARTIFACT_ID, {
  v: 1,
  title: "Sign-ins",
  pages: [{ id: "page", name: "Page", pos: "0" }],
  boards: Object.fromEntries(
    BOARDS.map((board, index) => [
      pathOf(board.name),
      {
        x: board.x,
        y: 0,
        w: 960,
        h: 860,
        title: board.name,
        page: "page",
        pos: String(index),
        is_interactive: false,
      },
    ]),
  ),
  notes: {},
  order: BOARDS.map((board) => pathOf(board.name)),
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
handleHostIds.set(epicHandle, HOST_ID);
epicHandle.store.setState({
  durabilityStatus: "local",
  recordsTransportStatus: "open",
  artifacts: { byId: { [ARTIFACT_ID]: artifact }, allIds: [ARTIFACT_ID] },
  chats: {
    allIds: [CHAT_ID],
    byId: {
      [CHAT_ID]: chatProjection(CHAT_ID, {
        title: "Helper",
        hostId: HOST_ID,
        userId: "user-1",
        chatKind: "bot",
        createdAt: 1,
        updatedAt: 1,
      }),
    },
  },
});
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
    const requestId = `selection-${String((this.requestCounter += 1))}`;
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
    websocketUrl: "ws://127.0.0.1:9/selection",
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
    requestId: () => `selection-${String((requestCounter += 1))}`,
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
      // An HTML page reads its comments before it takes one.
      "epic.listCommentThreads": () => ({ threads: [] }),
      // The edit overlay reads the board's source by hash, as it does live.
      "epic.readArtifactObject": (request: EpicReadArtifactObjectRequest) =>
        htmlBySha.has(request.sha256)
          ? {
              kind: "text",
              text: htmlBySha.get(request.sha256) ?? "",
              mediaType: "text/html",
              networkPolicy: "https-only",
            }
          : { kind: "unavailable", reason: "missing" },
    },
  });

const captures: Capture[] = [];
Object.assign(window, {
  runnerHost: {
    platform: {
      window: {
        captureRegion: async (rect: CanvasBox) => {
          const base64 = (await probeWindow.__photograph?.(rect)) ?? "";
          captures.push({ rect, base64 });
          return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
            .buffer;
        },
      },
    },
  },
});
function saveByAnother(): void {
  htmlBySha.set(NEWER_PAGE_SHA, NEWER_PAGE);
  const saved: ArtifactProjection = {
    ...artifact,
    head: {
      files: {
        ...files,
        [pathOf("first")]: {
          sha256: NEWER_PAGE_SHA,
          byteLength: new TextEncoder().encode(NEWER_PAGE).length,
          mediaType: "text/html",
          status: "local-only",
        },
      },
      capturedAt: 1,
    },
  };
  epicHandle.store.setState({
    artifacts: { byId: { [ARTIFACT_ID]: saved }, allIds: [ARTIFACT_ID] },
  });
}

probeWindow.__sendProbe = {
  serve: (url) => artifactBridge.serve(url),
  saveByAnother,
  captures: () => captures,
  cards: () =>
    (
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: EPIC_ID, chatId: CHAT_ID })
      ]?.browserAnnotations ?? []
    ).map((card) => ({
      imageHash: card.imageHash,
      board: "boardPath" in card.source ? card.source.boardPath : null,
    })),
};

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

const EMPTY: readonly never[] = [];
/** The chat's message box, as far as its cards go. */
function ComposerCards(): ReactNode {
  const records = useComposerDraftStore(
    (state) =>
      state.drafts[chatDraftKey({ epicId: EPIC_ID, chatId: CHAT_ID })]
        ?.browserAnnotations ?? EMPTY,
  );
  const imageFetcher = useLandingImageFetcher();
  return records.map((record) => (
    <BrowserAnnotationCard
      key={record.annotationId}
      record={record}
      onRemove={null}
      imageFetcher={imageFetcher}
      sessionObjectUrl={sessionObjectUrl}
      opensIn={null}
    />
  ));
}

function Canvas(): ReactNode {
  // The record as the task holds it now, which someone else can have saved.
  const shown = useStore(
    epicHandle.store,
    (state) => state.artifacts.byId[ARTIFACT_ID],
  );
  return (
    <CanvasSelectionProvider
      draftOwner="selection-tile"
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

function Page(): ReactNode {
  return (
    <HtmlArtifactCommentSurface
      draftOwner="selection-tile"
      epicId={EPIC_ID}
      artifactId={ARTIFACT_ID}
      artifactTitle={artifact.title}
      hostId={HOST_ID}
      viewTabId={VIEW_TAB_ID}
      source={{
        kind: "artifact",
        artifactId: ARTIFACT_ID,
        treePath: "",
        entryPath: "index.html",
        manifest: PAGE_MANIFEST,
        readSpan,
        resolveOutsideReference: NO_OUTSIDE_REFERENCE,
      }}
      caption={null}
      height={null}
      className="h-full w-full"
      onSize={() => undefined}
      onStatus={() => undefined}
      toolbarControls={null}
      menuItems={null}
      raiseToComment={false}
      commentable
    />
  );
}

/**
 * The page as a pane's tab with another one behind it. The app keeps an HTML tab
 * that is not in front by `visibility`, so the page keeps its box.
 */
function PageTab(): ReactNode {
  return (
    <>
      <div
        data-fixture-tab
        className="pointer-events-auto visible absolute inset-0 min-h-0"
      >
        <Page />
      </div>
      <div
        data-fixture-tab
        className="pointer-events-none invisible absolute inset-0 min-h-0"
        style={{ background: "rgb(34, 68, 204)" }}
      />
    </>
  );
}

export function CanvasSendPictureFixture(): ReactNode {
  return (
    // A desktop window: tabs at the left, the canvas pane, the task panel.
    <div className="relative h-screen w-screen bg-background">
      <aside
        className="absolute inset-y-0 left-0"
        style={{ width: 200, background: "rgb(0, 255, 255)" }}
      />
      {/* A colour no board has, so a picture of the panel can be told. */}
      <aside
        data-fixture-right-panel
        className="absolute inset-y-0 right-0"
        style={{ width: 400, background: "rgb(255, 0, 255)" }}
      >
        <ComposerCards />
      </aside>
      <div
        data-fixture-pane
        className="absolute overflow-hidden"
        style={{ top: 36, right: 400, bottom: 0, left: 200 }}
      >
        {SHOWS_PAGE ? <PageTab /> : <Canvas />}
      </div>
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
                      treePath: "canvas-selection",
                      user: { name: "You", color: "#14b8a6" },
                      resolveOutsideReference: () => null,
                      readSpan,
                    }}
                  >
                    <CanvasSendPictureFixture />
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
