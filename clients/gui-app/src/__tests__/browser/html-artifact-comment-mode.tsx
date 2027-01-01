import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { fetchRemoteHosts } from "@traycer-clients/shared/host-client/remote-fetcher";
import { HtmlArtifactCommentSurface } from "@/components/html-artifact/html-artifact-comment-surface";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  NO_OUTSIDE_REFERENCE,
  type ArtifactManifest,
  type ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { parseArtifactAddress } from "@/lib/sandbox/artifact-serving/artifact-address";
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
import { requestCommentThreadAnchorReveal } from "@/lib/comments/comment-editor-registry";
import { putTileInFront } from "@/lib/comments/__tests__/comment-tile-test-support";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The real comment surface on one long HTML page, served the way a tile
 * serves it: the artifact bridge composes the document, and the spec drives
 * the loaded page with real input. A fresh load writes a new id onto the
 * root, so a spec can tell "still this document" from "loaded again".
 */
const EPIC_ID = "comment-mode-epic";
const ARTIFACT_ID = "comment-mode-artifact";
const VIEW_TAB_ID = "comment-mode-view";
const HOST_ID = "comment-mode-host";
const FRAME_TITLE = "Comment page";
const ENTRY_PATH = "index.html";
const PAGE_SHA = "a".repeat(64);
const DETAIL_PATH = "detail.html";
const DETAIL_SHA = "d".repeat(64);
const BROKEN_PATH = "broken.html";
const BROKEN_SHA = "e".repeat(64);
/** Text a reader quoted, far down and deep inside tall blocks. */
const QUOTES_PATH = "quotes.html";
const QUOTES_SHA = "f".repeat(64);
const SECTION_COUNT = 42;
const DEEP_SECTION = 32;

const sections = Array.from({ length: SECTION_COUNT }, (_, index) => {
  const number = index + 1;
  if (number === DEEP_SECTION) {
    // Rows short enough that a hit even a few pixels off lands on a
    // neighbour, which is what the zoomed hit test has to rule out.
    const rows = Array.from(
      { length: 5 },
      (_row, row) =>
        `<li id="row-${String(row + 1)}">Row ${String(row + 1)}</li>`,
    ).join("");
    return `<section class="block"><h2 id="deep" data-tid="deep">Section ${String(number)}</h2><p>The deep section.</p><ul class="rows">${rows}</ul></section>`;
  }
  return `<section class="block"><h2>Section ${String(number)}</h2><p>Paragraph ${String(number)} of the page.</p></section>`;
}).join("");

const PAGE_STYLE = `<style>
html,body{margin:0}
body{font:16px/1.4 sans-serif}
.controls{padding:16px;display:flex;flex-direction:column;align-items:flex-start;gap:8px}
button,a,summary{font:inherit}
#note{width:200px}
section{min-height:140px;padding:12px 16px;border-top:1px solid #ddd}
#deep,#marked,#top{display:block;margin:0;padding:12px 16px;background:#e8eef8}
#fresh{margin:0;padding:12px 16px;background:#f4f0e6}
#tall{height:1600px;background:#eef4e8}
.rows{margin:0;padding:0;list-style:none}
.rows li{margin:0;padding:0;font-size:12px;line-height:14px}
</style>`;

const PAGE_CONTROLS = `<div class="controls">
<button id="counter" type="button">count 0</button>
<button id="touch" type="button">touch 0</button>
<a id="away" href="other.html">Leave</a>
<a id="detail" href="${DETAIL_PATH}">Detail</a>
<a id="broken" href="${BROKEN_PATH}">Broken</a>
<details id="fold"><summary id="fold-summary">Fold</summary><p>Inside the fold</p></details>
<input id="note" aria-label="Note">
<p id="fresh">A fresh paragraph to comment on.</p>
</div>`;

const PAGE_BEHAVIOR = `<script>
document.documentElement.dataset.loadId = String(Math.random());
document.documentElement.dataset.escaped = "0";
document.getElementById("counter").addEventListener("click", () => {
  const button = document.getElementById("counter");
  const next = Number(button.textContent.replace(/\\D/g, "") || "0") + 1;
  button.textContent = "count " + next;
});
document.getElementById("touch").addEventListener("touchend", () => {
  const next = Number(document.documentElement.dataset.touches || "0") + 1;
  document.documentElement.dataset.touches = String(next);
  document.getElementById("touch").textContent = "touch " + next;
});
window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const next = Number(document.documentElement.dataset.escaped || "0") + 1;
  document.documentElement.dataset.escaped = String(next);
});
</script>`;

function pageDocument(body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8">${PAGE_STYLE}</head><body>${body}${PAGE_BEHAVIOR}</body></html>`;
}

function entryPage(above: string): string {
  return pageDocument(
    `${above}<p id="top" data-tid="top">On the entry page.</p>${PAGE_CONTROLS}${sections}<div id="tall"></div>`,
  );
}

/**
 * `?drawing` puts a drawing in a short list above the entry page's first
 * paragraph, with room in the list for all of the drawing to be scrolled out.
 */
const DRAWING = new URLSearchParams(window.location.search).has("drawing")
  ? `<div style="height:300px"></div><div data-list style="height:60px;overflow:auto"><svg width="200" height="300" style="display:block"><rect id="shape" data-tid="shape" x="20" y="10" width="100" height="40" fill="teal"/></svg><div style="height:400px"></div></div>`
  : "";
/**
 * `?unmarked=tree` and `?unmarked=markers` put a short section above the entry
 * page's first paragraph, with a tag that has the page served without position
 * markers: one attribute over the limit, or at it, where a marker is one more.
 */
const UNMARKED_BY = new URLSearchParams(window.location.search).get("unmarked");
const UNMARKED =
  UNMARKED_BY === null
    ? ""
    : `<section data-tid="pay"><p id="pay">Pay Details</p></section><div${Array.from(
        { length: UNMARKED_BY === "tree" ? 257 : 256 },
        (_, index) => ` a${String(index)}="v"`,
      ).join("")}></div>`;
const PAGE_HTML = entryPage(`${DRAWING}${UNMARKED}`);
const DETAIL_HTML = pageDocument(
  `${PAGE_CONTROLS}<p id="marked" data-tid="marked">Marked on the detail page.</p><div id="tall"></div><p id="far" data-tid="far">Far down the detail page.</p><div style="height:900px"></div>`,
);

/** What is beside each quote on its line, which no other line has. */
const QUOTES = {
  early: { quote: "amber token", before: "early mark: ", after: " :early end" },
  late: { quote: "cobalt token", before: "late mark: ", after: " :late end" },
  inner: { quote: "olive token", before: "inner mark: ", after: " :inner end" },
} as const;

function lines(count: number, quoted: ReadonlyMap<number, string>): string {
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return quoted.get(number) ?? `row ${String(number)} of the log`;
  }).join("\n");
}

function quotedLine({
  quote,
  before,
  after,
}: (typeof QUOTES)[keyof typeof QUOTES]): string {
  return `${before}${quote}${after}`;
}

// Space between the blocks keeps each quote out of view until it is revealed.
const QUOTES_HTML = pageDocument(
  `<h2 id="quotes-top" data-tid="quotes-top">Logs</h2><div style="height:1500px"></div><pre id="tall-log">${lines(
    200,
    new Map([
      [3, quotedLine(QUOTES.early)],
      [197, quotedLine(QUOTES.late)],
    ]),
  )}</pre><div style="height:1500px"></div><pre id="own-scroll" style="overflow:auto;height:200px">${lines(
    100,
    new Map([[50, quotedLine(QUOTES.inner)]]),
  )}</pre><div style="height:1500px"></div>`,
);

interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}
interface CommentModeProbe {
  readonly brokenReads: () => number;
  readonly serve: (url: string) => Promise<ServedFile>;
  /** What the comments panel calls: select the thread, then ask its editor to reveal it. */
  readonly revealThread: (threadId: string) => void;
  readonly lastThreadId: () => string | null;
  /**
   * Writes the entry page anew, as somebody else does: it loads again, with a
   * paragraph added at its top, so that all below it has moved.
   */
  readonly changePage: () => void;
}
interface ProbeWindow extends Window {
  __commentModeProbe?: CommentModeProbe;
}
const probeWindow: ProbeWindow = window;

const pageBytes = new TextEncoder().encode(PAGE_HTML);
const detailBytes = new TextEncoder().encode(DETAIL_HTML);
const quotesBytes = new TextEncoder().encode(QUOTES_HTML);
const bytesBySha = new Map<string, Uint8Array>([
  [PAGE_SHA, pageBytes],
  [DETAIL_SHA, detailBytes],
  [QUOTES_SHA, quotesBytes],
]);

function manifestFile(
  sha256: string,
  bytes: Uint8Array,
): ArtifactManifest["files"][string] {
  return {
    sha256,
    byteLength: bytes.length,
    mediaType: "text/html",
    status: "local-only",
  };
}

let currentManifest: ArtifactManifest = {
  files: {
    [ENTRY_PATH]: manifestFile(PAGE_SHA, pageBytes),
    [DETAIL_PATH]: manifestFile(DETAIL_SHA, detailBytes),
    [QUOTES_PATH]: manifestFile(QUOTES_SHA, quotesBytes),
    // Present, so a link here is a page whose bytes never arrive.
    [BROKEN_PATH]: {
      sha256: BROKEN_SHA,
      byteLength: 1,
      mediaType: "text/html",
      status: "local-only",
    },
  },
};
const manifestListeners = new Set<(manifest: ArtifactManifest) => void>();

function publishManifest(next: ArtifactManifest): void {
  currentManifest = next;
  for (const listener of manifestListeners) listener(next);
}

/**
 * `?server=cloud` answers as Traycer cloud can: the page with the new id is
 * shown, and loaded again, before the request that wrote the id is answered.
 * A computer answers first.
 */
const SHOWS_PAGE_FIRST =
  new URLSearchParams(window.location.search).get("server") === "cloud";

/** The bytes a later navigation must be served, published once the comment lands. */
let pendingStamp: {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: Uint8Array;
} | null = null;
function publishStamp(): void {
  if (pendingStamp === null) return;
  const { path, sha256, bytes } = pendingStamp;
  pendingStamp = null;
  publishManifest({
    files: {
      ...currentManifest.files,
      [path]: {
        ...currentManifest.files[path],
        sha256,
        byteLength: bytes.length,
      },
    },
  });
}
let stampCount = 0;
let createdCount = 0;
let lastCreatedThreadId: string | null = null;

let brokenReads = 0;
const readSpan: ArtifactReadSpan = (hash, offset, length, signal) => {
  signal.throwIfAborted();
  if (hash === BROKEN_SHA) {
    brokenReads += 1;
    return Promise.resolve({ unavailable: "failed" });
  }
  const bytes = bytesBySha.get(hash);
  if (bytes === undefined) return Promise.resolve({ unavailable: "missing" });
  return Promise.resolve({
    bytes: bytes.slice(offset, offset + length),
    totalBytes: bytes.length,
    mediaType: "text/html",
  });
};

const SPAN_BYTES = 4 * 1024 * 1024;

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Native handlers reach the page through requests; the spec reaches this by `serve`. */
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
  private onLoad: () => void = () => undefined;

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
    const requestId = `comment-mode-${String((this.requestCounter += 1))}`;
    return new Promise<SandboxArtifactReply>((resolve) => {
      this.replies.set(requestId, resolve);
      for (const handler of this.handlers)
        handler({ requestId, mountId, path, offset, length: SPAN_BYTES });
    });
  }

  /** Settles when the frame next asks for a page. */
  nextLoad(): Promise<void> {
    return new Promise((resolve) => {
      this.onLoad = resolve;
    });
  }

  async serve(url: string): Promise<ServedFile> {
    this.onLoad();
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
/** The tile the surface is drawn in, the one in front. */
const SURFACE_TILE = {
  tileInstanceId: "comment-mode-tile",
  registerAdapter: () => () => undefined,
};
probeWindow.__commentModeProbe = {
  brokenReads: () => brokenReads,
  serve: (url) => artifactBridge.serve(url),
  revealThread: (threadId) => {
    useCommentThreadsStore.getState().setActiveThread(EPIC_ID, threadId);
    requestCommentThreadAnchorReveal(
      {
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        viewTabId: VIEW_TAB_ID,
        tileInstanceId: SURFACE_TILE.tileInstanceId,
      },
      threadId,
    );
  },
  lastThreadId: () => lastCreatedThreadId,
  changePage: () => {
    const sha256 = "f".repeat(64);
    const bytes = new TextEncoder().encode(
      entryPage("<p>Added by somebody else.</p>"),
    );
    bytesBySha.set(sha256, bytes);
    publishManifest({
      files: {
        ...currentManifest.files,
        [ENTRY_PATH]: manifestFile(sha256, bytes),
      },
    });
  },
};

const files: Record<string, ArtifactObjectRef> = {
  [ENTRY_PATH]: {
    sha256: PAGE_SHA,
    byteLength: pageBytes.length,
    mediaType: "text/html",
    status: "local-only",
  },
};
const artifact: ArtifactProjection = {
  id: ARTIFACT_ID,
  kind: "html",
  title: FRAME_TITLE,
  layout: "folder",
  folderName: "comment-mode",
  parentId: null,
  artifactRoomId: "comment-mode-room",
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: false,
  head: { files, capturedAt: 0 },
};

const TOP_THREAD: CommentThreadWire = {
  threadId: "thread-top",
  resolved: false,
  createdAt: 0,
  comments: [
    {
      commentId: "thread-top-c1",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "about the top of the entry page" },
            ],
          },
        ],
      },
      createdAt: 0,
      updatedAt: null,
      author: { userId: "user-1", fallbackHandle: "You" },
    },
  ],
  data: {
    createdByUserId: "user-1",
    anchorKind: "element",
    artboard: ENTRY_PATH,
    elementId: "top",
    label: "Top",
  },
};

const DEEP_THREAD: CommentThreadWire = {
  threadId: "thread-deep",
  resolved: false,
  createdAt: 1,
  comments: [
    {
      commentId: "thread-deep-c1",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "about the deep section" }],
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
    anchorKind: "element",
    artboard: ENTRY_PATH,
    elementId: "deep",
    label: "Section 32",
  },
};

const MARKED_THREAD: CommentThreadWire = {
  threadId: "thread-marked",
  resolved: false,
  createdAt: 2,
  comments: [
    {
      commentId: "thread-marked-c1",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "about the marked paragraph" }],
          },
        ],
      },
      createdAt: 2,
      updatedAt: null,
      author: { userId: "user-1", fallbackHandle: "You" },
    },
  ],
  data: {
    createdByUserId: "user-1",
    anchorKind: "element",
    artboard: DETAIL_PATH,
    elementId: "marked",
    label: "Marked",
  },
};

function threadOn(
  threadId: string,
  createdAt: number,
  data: Omit<CommentThreadWire["data"], "createdByUserId" | "artboard">,
): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt,
    comments: [
      {
        commentId: `${threadId}-c1`,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "about the logs" }],
            },
          ],
        },
        createdAt,
        updatedAt: null,
        author: { userId: "user-1", fallbackHandle: "You" },
      },
    ],
    data: { createdByUserId: "user-1", artboard: QUOTES_PATH, ...data },
  };
}

// The first brings a spec to the page; the rest are a reader's quotes on it.
const QUOTE_THREADS: CommentThreadWire[] = [
  threadOn("thread-quotes-top", 3, {
    anchorKind: "element",
    elementId: "quotes-top",
    label: "Logs",
  }),
  ...Object.entries(QUOTES).map(([name, { quote, before, after }], index) =>
    threadOn(`thread-quote-${name}`, 4 + index, {
      anchorKind: "artifact",
      quotedText: quote,
      before,
      after,
    }),
  ),
];

let threads: CommentThreadWire[] = [
  TOP_THREAD,
  DEEP_THREAD,
  MARKED_THREAD,
  ...QUOTE_THREADS,
];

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
epicHandle.store.setState({
  durabilityStatus: "local",
  recordsTransportStatus: "open",
  hostTransportStatus: "open",
  artifacts: { byId: { [ARTIFACT_ID]: artifact }, allIds: [ARTIFACT_ID] },
  commentThreads: { byArtifactId: { [ARTIFACT_ID]: threads } },
});
/**
 * `?savesInBackground` has a computer that takes a first comment with its own
 * ids, so the box closes at the press and the comment is saved from there on.
 */
const SAVES_IN_BACKGROUND = new URLSearchParams(window.location.search).has(
  "savesInBackground",
);
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createCommentThread": { major: 1, minor: SAVES_IN_BACKGROUND ? 4 : 3 },
});

const queryClient = createAppQueryClient();
const mockRunnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/comment-mode",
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
// so the frame would show the desktop-only placeholder instead of the page.
const runnerHost: IRunnerHost = Object.assign(
  Object.create(MockRunnerHost.prototype) as IRunnerHost,
  mockRunnerHost,
  { sandboxArtifacts: artifactBridge },
);
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `comment-mode-${String((requestCounter += 1))}`,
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
      "epic.readArtifactObject": (request: EpicReadArtifactObjectRequest) => {
        if (request.sha256 === BROKEN_SHA)
          return { kind: "unavailable", reason: "failed" };
        const bytes = bytesBySha.get(request.sha256);
        if (bytes === undefined)
          return { kind: "unavailable", reason: "missing" };
        return {
          kind: "text",
          text: new TextDecoder().decode(bytes),
          mediaType: "text/html",
          networkPolicy: "https-only",
        };
      },
      "epic.listCommentThreads": (_request: ListCommentThreadsRequest) => ({
        threads,
      }),
      "epic.editArtboard": async (request: EpicEditArtboardRequest) => {
        if (request.edit.kind !== "insert-tid-only") {
          return {
            ok: false as const,
            reason: "unsupported",
            detail: "This fixture only stamps a comment id.",
          };
        }
        const stored = currentManifest.files[request.boardPath].sha256;
        if (request.locator.kind === "tid") {
          const { tid } = request.locator;
          return {
            ok: true as const,
            tid,
            sha256After: stored,
            splices: [],
          };
        }
        if (request.servedSha256 !== stored) {
          return {
            ok: false as const,
            reason: "stale",
            detail: "The page changed since it was picked in.",
          };
        }
        const current = bytesBySha.get(request.servedSha256);
        if (current === undefined) {
          return {
            ok: false as const,
            reason: "missing",
            detail: "The page being commented on is not served.",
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
            detail: "The comment id could not be written into the page.",
          };
        }
        const sha256After = stampCount.toString(16).padStart(64, "0");
        const stamped = new TextEncoder().encode(edited.text);
        // Available to the next read immediately. From a computer, the manifest
        // the frame is serving moves only once the comment itself has been
        // created, after the live document has adopted this revision.
        bytesBySha.set(sha256After, stamped);
        pendingStamp = {
          path: request.boardPath,
          sha256: sha256After,
          bytes: stamped,
        };
        if (SHOWS_PAGE_FIRST) {
          const loaded = artifactBridge.nextLoad();
          publishStamp();
          await loaded;
        }
        return {
          ok: true as const,
          tid,
          sha256After,
          splices: edited.splices,
        };
      },
      "epic.createCommentThread": (request: CreateCommentThreadRequest) => {
        createdCount += 1;
        const threadId =
          request.ids?.threadId ?? `thread-posted-${String(createdCount)}`;
        const commentId = request.ids?.commentId ?? `${threadId}-c1`;
        const anchor = request.anchor;
        if (anchor !== undefined && anchor.kind === "element") {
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
          threads = [...threads, thread];
          epicHandle.store.setState({
            commentThreads: { byArtifactId: { [ARTIFACT_ID]: threads } },
          });
          if (pendingStamp?.path === anchor.artboard) publishStamp();
        }
        lastCreatedThreadId = threadId;
        return { threadId, commentId };
      },
    },
  });

/** Holds the page back until the host client has its request context. */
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

/**
 * `?layout=chat-row` lays the surface out as a task chat's artifact card: a
 * height of its own, in a transcript row that contains its layout and paint
 * (`ChatTimelineRow`), in a list that scrolls, raising itself to comment.
 */
const CHAT_ROW =
  new URLSearchParams(window.location.search).get("layout") === "chat-row";
const CARD_HEIGHT_PX = 260;

function Placement(props: { readonly children: ReactNode }): ReactNode {
  if (!CHAT_ROW)
    return <div style={{ height: "100%", minHeight: 0 }}>{props.children}</div>;
  return (
    <div
      data-fixture-transcript
      style={{ height: "100%", minHeight: 0, overflowY: "auto" }}
    >
      <div style={{ height: 120 }} />
      <div
        data-message-id="card-turn"
        data-row-key="card-turn"
        className="mx-auto w-full px-6 pb-2 [contain:layout_paint_style]"
        style={{ height: CARD_HEIGHT_PX }}
      >
        <div className="flex h-full min-h-0 flex-col">{props.children}</div>
      </div>
      <div style={{ height: 1600 }} />
    </div>
  );
}

export function CommentModeFixture(): ReactNode {
  const [manifest, setManifest] = useState(currentManifest);
  useEffect(() => {
    manifestListeners.add(setManifest);
    return () => {
      manifestListeners.delete(setManifest);
    };
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          // The runtime disposes itself when this function's identity changes.
          // A comment publishes a new manifest and re-renders here; a fresh
          // function would reload the page whose stamp was just adopted.
          remoteFetcher={fetchRemoteHosts}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <RequestContext>
            <EpicSessionContext.Provider value={epicHandle}>
              <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
                <TabHostContext.Provider value={HOST_ID}>
                  <TooltipProvider>
                    <TileFindContext value={SURFACE_TILE}>
                      <Placement>
                        <HtmlArtifactCommentSurface
                          draftOwner="comment-mode-tile"
                          epicId={EPIC_ID}
                          artifactId={ARTIFACT_ID}
                          artifactTitle={FRAME_TITLE}
                          hostId={HOST_ID}
                          viewTabId={VIEW_TAB_ID}
                          source={{
                            kind: "artifact",
                            artifactId: ARTIFACT_ID,
                            treePath: "",
                            entryPath: ENTRY_PATH,
                            manifest,
                            readSpan,
                            resolveOutsideReference: NO_OUTSIDE_REFERENCE,
                          }}
                          caption={null}
                          preview={CHAT_ROW ? { open: null } : undefined}
                          onStatus={() => undefined}
                          toolbarControls={null}
                          menuItems={null}
                          raiseToComment={CHAT_ROW}
                          commentable
                        />
                      </Placement>
                    </TileFindContext>
                  </TooltipProvider>
                </TabHostContext.Provider>
              </EpicViewTabContext.Provider>
            </EpicSessionContext.Provider>
          </RequestContext>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

putTileInFront(VIEW_TAB_ID, SURFACE_TILE.tileInstanceId);

const container = document.getElementById("root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(<CommentModeFixture />);
