import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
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
import { Toaster } from "@/components/ui/sonner";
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
 * in the pane as an HTML artifact, in the canvas's place, one tab of two, the
 * other a plain colour. `?named` gives the page's element an id in its file, and
 * `?hollow` gives the first board an outline larger than the board shows.
 */
const EPIC_ID = "send-epic";
const ARTIFACT_ID = "send-artifact";
const VIEW_TAB_ID = "send-view";
const HOST_ID = "send-host";
const CHAT_ID = "send-chat";

const query = new URLSearchParams(window.location.search);
/**
 * With `?stacked`, the first board has two more elements: the edge of a later
 * board lies over one and a sticky note over the other.
 */
const isStacked = query.has("stacked");
/** With `?circled`, a circle is drawn round the first board's element. */
const isCircled = query.has("circled");
/**
 * With `?backed=<hex>`, the boards' corners are round, and the first board's
 * element is all of it, over an earlier board of that colour.
 */
const backed = query.get("backed");
/**
 * With `?alike`, a script adds two cards that are alike for more levels than a
 * selector takes in, told apart by their text and colour.
 */
const isAlike = query.has("alike");
/** With `?tagged`, the first board's element has an id of its own. */
const isTagged = query.has("tagged");
/**
 * With `?heavy`, the second board weighs more than all the pages the app keeps
 * loaded: while it is in view the first board's page is unloaded.
 */
const isHeavy = query.has("heavy");
/**
 * With `?paged`, the canvas has a second page, with a board where the first page
 * has its first: earlier in the order than that one, or with `?paged=over`
 * later, and so over it while both are loaded.
 */
const paged = query.get("paged");

const elsewhere = {
  name: "elsewhere",
  x: 0,
  y: 0,
  sha: "f".repeat(64),
  colour: "#7722aa",
  page: "second",
};

const FIRST_BOARD = {
  name: "first",
  x: 0,
  y: 0,
  sha: "a".repeat(64),
  colour: "#00aa77",
  page: "page",
};
/**
 * Two boards alike in layout, told apart by their element's colour, far enough
 * apart that the pane shows one.
 */
const BOARDS = [
  ...(paged === "" ? [elsewhere] : []),
  ...(backed === null
    ? []
    : [
        {
          name: "behind",
          x: -100,
          y: -100,
          sha: "d".repeat(64),
          colour: `#${backed}`,
          page: "page",
        },
      ]),
  FIRST_BOARD,
  {
    name: "lookalike",
    x: 2000,
    y: 0,
    sha: "b".repeat(64),
    colour: "#cc2222",
    page: "page",
  },
  ...(isStacked
    ? [
        {
          name: "over",
          x: 880,
          y: 560,
          sha: "c".repeat(64),
          colour: "#3344cc",
          page: "page",
        },
      ]
    : []),
  ...(paged === "over" ? [elsewhere] : []),
];
const pathOf = (name: string): string => `boards/${name}.html`;

const SHOWS_PAGE = query.has("page");
const PAGE_STYLE = `html,body{margin:0}body{height:2000px;font:14px sans-serif;background:#111111;color:#eee}section{background:#00aa77}aside{background:#885522}`;
const NAMED = query.has("named") ? ' data-tid="profiles"' : "";
/** A page that scrolls, its element one plain colour and a block of another. */
const scrollingPage = (
  elementTop: number,
  blockTop: number,
  revision: number,
): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_STYLE}section,aside{position:absolute;left:100px;width:583px;height:200px}section{top:${String(elementTop)}px}aside{top:${String(blockTop)}px}</style></head><body data-revision="${String(revision)}"><section aria-label="Profiles"${NAMED}>Profiles</section><aside aria-label="Billing">Billing</aside></body></html>`;
/** A scroll by 220px brings the block to where the element was. */
const SCROLLING_PAGE = scrollingPage(256, 476, 1);
const SCROLLING_PAGE_SHA = "4".repeat(64);
/** An outline with nothing in it, wider and taller than a board. */
const HOLLOW_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0}body{width:3000px;height:3000px;background:#111111}svg{position:absolute;left:100px;top:256px}</style></head><body><svg width="2000" height="2000"><rect data-tid="profiles" x="10" y="10" width="1980" height="1980" fill="none" stroke="#00aa77" stroke-width="20"/></svg></body></html>`;

/**
 * With `?undrawable`, the first board's element holds a video, which no drawing
 * of a page can show: its picture can only be a photograph.
 */
const isUndrawable = query.has("undrawable");
/** With `?whole`, the boards have round corners, as some devices' do. */
function roundness(): number {
  if (query.has("whole")) return 24;
  return backed === null ? 0 : 12;
}
const boardRadius = roundness();

/** What a board's page has beside its element, as the query says. */
function extrasOf({ name, colour }: (typeof BOARDS)[number]): string {
  if (name === "behind") return `<style>body{background:${colour}}</style>`;
  if (name !== "first") return "";
  if (isAlike)
    return `<script>for(const [left,colour,text] of [[238,"#225588","Ana"],[538,"#885522","Bo"]]){let box=document.createElement("div");box.dataset.card=text;box.style="position:absolute;top:600px;left:"+left+"px";document.body.append(box);for(let level=0;level<9;level++){const next=document.createElement("div");box.append(next);box=next}box.style="width:280px;height:200px;background:"+colour;box.textContent=text}</script>`;
  return backed === null
    ? ""
    : "<style>section{left:0;top:0;width:100%;height:100%}</style>";
}

function boardHtml(board: (typeof BOARDS)[number]): string {
  const { name, colour } = board;
  if (name === "first" && query.has("scrolls")) return SCROLLING_PAGE;
  if (name === "first" && query.has("hollow")) return HOLLOW_PAGE;
  const video = isUndrawable && name === "first" ? "<video></video>" : "";
  const covered =
    isStacked && name === "first"
      ? `<aside style="position:absolute;left:600px;top:600px;width:300px;height:100px;margin:0;background:#884400">Under a board</aside><article style="position:absolute;left:238px;top:600px;width:300px;height:100px;background:#440088">Under a note</article>`
      : "";
  const id = isTagged && name === "first" ? ' data-tid="profiles"' : "";
  const weight =
    isHeavy && name === "lookalike"
      ? `<!--${"x".repeat(3 * 1024 * 1024)}-->`
      : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{font:14px sans-serif;background:#111;color:#eee}section{position:absolute;left:238px;top:256px;width:583px;height:200px;box-sizing:border-box;padding:16px;border:1px solid #fff;background:${colour}}video{position:absolute;right:16px;bottom:16px;width:40px;height:30px}footer{position:absolute;left:24px;bottom:8px}</style></head><body><section${id} aria-label="Profiles">Profiles${video}</section>${covered}${extrasOf(board)}<footer>${name}</footer>${weight}</body></html>`;
}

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
  /** Raises a toast at the top of the window, which stays. */
  readonly raiseToast: () => void;
  /** Every picture the window has handed over. */
  readonly captures: () => readonly Capture[];
  /** How many the app has asked for and not yet been handed. */
  readonly capturesOwed: () => number;
  /** Someone else saves the first board, with one of `SAVED_PAGES`. */
  readonly saveByAnother: (page: keyof typeof SAVED_PAGES) => void;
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

/** What someone else can save over the first board. */
const SAVED_PAGES = {
  /** Its scrolling page, the element higher and the block where it was. */
  moved: { sha: "1".repeat(64), html: scrollingPage(36, 256, 2) },
  /** Its scrolling page, both where they were. */
  "in-place": { sha: "2".repeat(64), html: scrollingPage(256, 476, 2) },
  /** Its own page, the element 100px lower, and orange. */
  lower: {
    sha: "3".repeat(64),
    html: boardHtml(FIRST_BOARD)
      .replace("top:256px", "top:356px")
      .replace(FIRST_BOARD.colour, "#aa7700"),
  },
};

const htmlBySha = new Map([
  ...BOARDS.map((board) => [board.sha, boardHtml(board)] as const),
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
      byteLength: new TextEncoder().encode(boardHtml(board)).length,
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

const STICKY_NOTE = {
  type: "sticky",
  x: 100,
  y: 660,
  w: 200,
  h: 140,
  text: "A note",
  color: "#ffee00",
  page: "page",
  pos: "9",
} as const;
/** It passes through the margin of the element's picture, clear of the element. */
const CIRCLE = {
  type: "oval",
  x: 99.5,
  y: 206,
  w: 860,
  h: 300,
  size: 8,
  color: "#ff8800",
  page: "page",
  pos: "9",
} as const;

const canvasStore = openProofCanvas(ARTIFACT_ID, {
  v: 1,
  title: "Sign-ins",
  pages: [
    { id: "page", name: "Page", pos: "0" },
    ...(paged === null ? [] : [{ id: "second", name: "Second", pos: "1" }]),
  ],
  boards: Object.fromEntries(
    BOARDS.map((board, index) => [
      pathOf(board.name),
      {
        x: board.x,
        y: board.y,
        w: 960,
        h: 860,
        radius: boardRadius,
        title: board.name,
        page: board.page,
        pos: String(index),
        is_interactive: false,
      },
    ]),
  ),
  notes: {
    ...(isStacked ? { sticky: STICKY_NOTE } : {}),
    ...(isCircled ? { circle: CIRCLE } : {}),
  },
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
let capturesAsked = 0;
Object.assign(window, {
  runnerHost: {
    platform: {
      window: {
        captureRegion: async (rect: CanvasBox) => {
          capturesAsked += 1;
          const base64 = (await probeWindow.__photograph?.(rect)) ?? "";
          captures.push({ rect, base64 });
          return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
            .buffer;
        },
      },
    },
  },
});
function saveByAnother(page: keyof typeof SAVED_PAGES): void {
  const { sha, html } = SAVED_PAGES[page];
  htmlBySha.set(sha, html);
  const saved: ArtifactProjection = {
    ...artifact,
    head: {
      files: {
        ...files,
        [pathOf("first")]: {
          sha256: sha,
          byteLength: new TextEncoder().encode(html).length,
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
  raiseToast: () => {
    toast("Copied", { position: "top-center", duration: Infinity });
  },
  captures: () => captures,
  capturesOwed: () => capturesAsked - captures.length,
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
      <Toaster />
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
