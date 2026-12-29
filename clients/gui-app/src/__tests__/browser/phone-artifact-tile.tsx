import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  EpicReadArtifactObjectRequest,
  EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import type {
  CommentThreadWire,
  CreateCommentThreadRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { EpicListHtmlArtifactVersionsResponse } from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  SandboxArtifactBridge,
  SandboxArtifactOriginParts,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { openProofCanvas } from "@/components/canvas-artifact/canvas-proof-fixture";
import { CanvasArtifactFixtureProvider } from "@/components/canvas-artifact/canvas-surface-context";
import { MobileEpicTileView } from "@/components/epic-canvas/mobile/mobile-epic-tile-view";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { HeaderlessCallRow } from "@/components/layout/voice/header-call-control";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { parseNestedFocusTargetFromHref } from "@/lib/epic-nested-focus-route";
import { useHostBinding } from "@/lib/host";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { useScreenFilledByTile } from "@/stores/layout/screen-filling-tile-store";
import { setNativeKeyboardSnapshot } from "@/lib/native-keyboard";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { NO_OUTSIDE_REFERENCE } from "@/lib/sandbox/artifact-serving";
import { parseArtifactAddress } from "@/lib/sandbox/artifact-serving/artifact-address";
import { answerClaimedSystemBack } from "@/lib/system-back-claims";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  EpicArtifactRef,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { createFixtureMessengerFactory } from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import { PhoneChatRecordBody } from "./phone-artifact-chat";
import "@/lib/theme-applier";
import "@/index.css";
import "../../../../mobile/src/web/index.native.css";

/**
 * AN ARTIFACT IN THE REAL PHONE TILE: the tile's own bar, body and comment
 * dock, as the installed app lays them out.
 *
 * `?artifact=pages` (the default) is an HTML artifact of five pages, `page`
 * one of a single page, and `canvas` a canvas of four boards on two pages.
 * `pages-two` is a second artifact of five pages, to show beside the first.
 * `?from=chat` starts on a chat instead, with no artifact open: the artifacts
 * are opened from it, under the installed app's history.
 *
 * `?theme=dark` draws it dark. The probe stands in for what a browser has no
 * way to do: the keyboard of an iPhone, which lies over the page, and Back.
 */
const PARAMS = new URLSearchParams(window.location.search);
const SHOWN = PARAMS.get("artifact") ?? "pages";
const FROM_CHAT = PARAMS.get("from") === "chat";
if (PARAMS.get("theme") === "dark")
  useSettingsStore.getState().setTheme("dark");

const EPIC_ID = "phone-artifact-epic";
const HOST_ID = "phone-artifact-host";
const USER_ID = "phone-artifact-user";
const TAB_ID = "phone-artifact-tab";
const PANE_ID = "phone-artifact-pane";

const PAGE_STYLE = `<style>
html,body{margin:0}
body{font:16px/1.5 sans-serif;padding:16px}
h1{font-size:24px;margin:16px 0 8px}
section{padding:12px 0;border-top:1px solid #ddd}
</style>`;
const SECTIONS = Array.from(
  { length: 14 },
  (_unused, index) =>
    `<section id="section-${String(index + 1)}" data-tid="section-${String(index + 1)}"><h2 data-tid="heading-${String(index + 1)}">Section ${String(index + 1)}</h2><p id="text-${String(index + 1)}" data-tid="text-${String(index + 1)}">What this part of the plan does, said in a sentence or two that a phone has to wrap.</p></section>`,
).join("");

function htmlPage(title: string, links: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>${PAGE_STYLE}</head><body><nav>${links}</nav><h1>${title}</h1>${SECTIONS}</body></html>`;
}

const LINKS = [
  ["core-flows.html", "Core flows"],
  ["tech-plan.html", "Tech plan"],
  ["whole-system.html", "Whole system"],
  ["router_decisions.html", "Router decisions"],
]
  .map(([href, label]) => `<a href="${href}">${label}</a>`)
  .join(" · ");
const PAGES: Record<string, string> = {
  "index.html": htmlPage("Voice over the bot surface", LINKS),
  // The one page with a bar stuck to its top.
  "core-flows.html": htmlPage("Core flows", LINKS).replace(
    "<h1>",
    '<div style="position:sticky;top:0;background:#eee;padding:24px">Filter</div><h1>',
  ),
  "tech-plan.html": htmlPage("Tech plan", LINKS),
  "whole-system.html": htmlPage("Voice layer: the whole system", LINKS),
  "router_decisions.html": htmlPage("Router decisions", LINKS),
};

function board(title: string, wide: boolean): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{font:${wide ? "20px" : "16px"}/1.4 sans-serif;display:grid;grid-template-columns:${wide ? "220px 1fr" : "1fr"};background:#fff;color:#111}aside{background:#e6e6e6;padding:16px}main{display:grid;place-content:center;gap:12px;text-align:center}button{font:inherit;padding:8px 16px}</style></head><body>${wide ? '<aside data-tid="aside"><p>Home</p><p>All tasks</p></aside>' : ""}<main><h1 data-tid="heading">${title}</h1><p data-tid="line">What should we work on?</p><button data-tid="button">Continue</button></main></body></html>`;
}
const BOARDS: Record<string, string> = {
  "boards/update-ready.html": board("Update is ready", true),
  "boards/whats-new.html": board("What's new", true),
  "boards/phone.html": board("On the phone", false),
  "boards/empty.html": board("Nothing new", true),
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

const bytesBySha = new Map<string, Uint8Array>();
async function storeFiles(
  files: Readonly<Record<string, string>>,
): Promise<Record<string, ArtifactObjectRef>> {
  const stored: Record<string, ArtifactObjectRef> = {};
  for (const [path, text] of Object.entries(files)) {
    const bytes = new TextEncoder().encode(text);
    const sha256 = await sha256Hex(bytes);
    bytesBySha.set(sha256, bytes);
    stored[path] = {
      sha256,
      byteLength: bytes.length,
      mediaType: "text/html",
      status: "local-only",
    };
  }
  return stored;
}

function artifactOf(
  id: string,
  kind: "html" | "canvas",
  title: string,
  files: Record<string, ArtifactObjectRef>,
): ArtifactProjection {
  return {
    id,
    kind,
    title,
    layout: "folder",
    folderName: id,
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    head: { files, capturedAt: 0 },
  };
}
const ARTIFACTS: readonly ArtifactProjection[] = [
  artifactOf("pages", "html", "voice-plan", await storeFiles(PAGES)),
  artifactOf(
    "page",
    "html",
    "Release notes",
    await storeFiles({ "index.html": htmlPage("Release notes", "") }),
  ),
  artifactOf("pages-two", "html", "voice-plan-two", await storeFiles(PAGES)),
  artifactOf(
    "canvas",
    "canvas",
    "What's New — design",
    await storeFiles(BOARDS),
  ),
];

const canvasStore = openProofCanvas("canvas", {
  v: 1,
  title: "What's New — design",
  pages: [
    { id: "flow", name: "Update flow", pos: "0" },
    { id: "empty", name: "Empty states", pos: "1" },
  ],
  boards: Object.fromEntries(
    [
      {
        path: "boards/update-ready.html",
        title: "1 · Update is ready (today)",
        x: 0,
        w: 1280,
        h: 800,
        page: "flow",
      },
      {
        path: "boards/whats-new.html",
        title: "2 · What's new, opened from the sidebar",
        x: 1400,
        w: 1280,
        h: 800,
        page: "flow",
      },
      {
        path: "boards/phone.html",
        title: "3 · On the phone",
        x: 2800,
        w: 390,
        h: 844,
        page: "flow",
      },
      {
        path: "boards/empty.html",
        title: "Nothing new",
        x: 0,
        w: 1280,
        h: 800,
        page: "empty",
      },
    ].map(({ path, title, x, w, h, page }, index) => [
      path,
      { x, y: 0, w, h, title, page, pos: String(index) },
    ]),
  ),
  notes: {
    note: { type: "title", x: 0, y: -160, text: "Sign-up flow" },
    sticky: {
      type: "sticky",
      x: 283,
      y: -80,
      w: 240,
      h: 340,
      text: "Payment still needs its error state",
    },
  },
  order: Object.keys(BOARDS),
  extra: {},
});

function paragraph(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function commentOn(
  threadId: string,
  content: JsonContent,
  data: CommentThreadWire["data"],
): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [
      {
        commentId: `${threadId}-c1`,
        content,
        createdAt: 1,
        updatedAt: null,
        author: { userId: USER_ID, fallbackHandle: "You" },
      },
    ],
    data,
  };
}

useAuthStore.setState({
  status: "signed-in",
  profile: { userId: USER_ID, userName: USER_ID, email: `${USER_ID}@test.dev` },
  contextMetadata: { userId: USER_ID, username: USER_ID },
});
const session = openStoreForTest({
  epicId: EPIC_ID,
  userId: USER_ID,
  factories: silentLaneFactories(),
  writeCommand: null,
});
handleHostIds.set(session, HOST_ID);
getOpenEpicRegistry().acquire(EPIC_ID, () => session);
session.store.setState({
  durabilityStatus: "local",
  recordsTransportStatus: "open",
  artifactRecordMode: WHOLE_LIST_MODE,
  artifactRecordDisplayMode: WHOLE_LIST_MODE,
  statusAuthorityEpoch: WHOLE_LIST_MODE.authorityEpoch,
  artifacts: {
    allIds: ARTIFACTS.map(({ id }) => id),
    byId: Object.fromEntries(ARTIFACTS.map((row) => [row.id, row])),
  },
  commentThreads: {
    byArtifactId: {
      canvas: [
        commentOn("thread-heading", paragraph("Say what changed here"), {
          createdByUserId: USER_ID,
          anchorKind: "element",
          artboard: "boards/update-ready.html",
          elementId: "heading",
          label: "h1",
        }),
        commentOn("thread-point", paragraph("Room for one more board"), {
          createdByUserId: USER_ID,
          anchorKind: "canvas-point",
          page: "flow",
          x: 1340,
          y: 900,
        }),
      ],
    },
  },
});
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createCommentThread": { major: 1, minor: 3 },
  "epic.listHtmlArtifactVersions": { major: 1, minor: 0 },
});

const TILES: readonly EpicArtifactRef[] = ARTIFACTS.map(
  ({ id, kind, title }) => ({
    id,
    instanceId: `${id}-instance`,
    type: kind === "canvas" ? "canvas" : "html",
    name: title,
    hostId: HOST_ID,
  }),
);
const CHAT_TILE: EpicCanvasTileRef = {
  id: "phone-artifact-chat",
  instanceId: "chat-instance",
  type: "chat",
  name: "Voice plan chat",
  hostId: HOST_ID,
};
if (FROM_CHAT)
  session.store.setState({
    chats: {
      allIds: [CHAT_TILE.id],
      byId: {
        [CHAT_TILE.id]: chatProjection(CHAT_TILE.id, {
          title: CHAT_TILE.name,
          userId: USER_ID,
          hostId: HOST_ID,
        }),
      },
    },
  });
const OPEN_TILES: readonly EpicCanvasTileRef[] = FROM_CHAT
  ? [CHAT_TILE]
  : TILES;
const TILE_INSTANCE_IDS = OPEN_TILES.map(({ instanceId }) => instanceId);
const SHOWN_INSTANCE_ID = FROM_CHAT
  ? CHAT_TILE.instanceId
  : `${SHOWN}-instance`;
const tabRef = { kind: "epic" as const, id: TAB_ID };
useTabsStore.setState({
  items: [{ kind: "tab", id: "phone-artifact-item", ref: tabRef }],
  activeItemId: "phone-artifact-item",
  stripOrder: [tabRef],
});
useEpicCanvasStore.setState({
  tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Task" } },
  openTabOrder: [TAB_ID],
  activeTabId: TAB_ID,
  canvasByTabId: {
    [TAB_ID]: {
      root: {
        kind: "pane",
        id: PANE_ID,
        tabInstanceIds: TILE_INSTANCE_IDS,
        activeTabId: SHOWN_INSTANCE_ID,
        previewTabId: null,
        activationHistory: TILE_INSTANCE_IDS,
      },
      activePaneId: PANE_ID,
      tilesByInstanceId: Object.fromEntries(
        OPEN_TILES.map((ref) => [ref.instanceId, ref]),
      ),
      sizesByGroupId: {},
    },
  },
});
setMobileApp(true);
setMobileAppPlatform("ios");
setPhoneLayoutOnly(true);

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}

/** Native handlers reach the page through requests; a spec reaches this by `serve`. */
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
  onCancel(): Disposable {
    return { dispose: () => undefined };
  }
  respond(reply: SandboxArtifactReply): Promise<void> {
    this.replies.get(reply.requestId)?.(reply);
    this.replies.delete(reply.requestId);
    return Promise.resolve();
  }
  /** Every file here is small enough for one span. */
  async serve(url: string): Promise<ServedFile> {
    const address = parseArtifactAddress(url);
    if (address === null)
      return { status: 404, mediaType: "text/plain", base64: "" };
    const requestId = `phone-artifact-${String((this.requestCounter += 1))}`;
    const reply = await new Promise<SandboxArtifactReply>((resolve) => {
      this.replies.set(requestId, resolve);
      for (const handler of this.handlers)
        handler({
          requestId,
          mountId: address.mountId,
          path: address.path,
          offset: 0,
          length: 4 * 1024 * 1024,
        });
    });
    return reply.kind === "unavailable"
      ? { status: reply.status, mediaType: "text/plain", base64: "" }
      : {
          status: 200,
          mediaType: reply.mediaType,
          base64: base64Of(reply.bytes),
        };
  }
}
const artifactBridge = new FixtureArtifactBridge();

declare global {
  interface Window {
    __phoneArtifactProbe?: {
      readonly serve: (url: string) => Promise<ServedFile>;
      /** Lays an iPhone's keyboard of this height over the page; 0 puts it away. */
      readonly keyboard: (heightPx: number) => void;
      /** The phone's Back: whether the screen took it. */
      readonly back: () => boolean;
      readonly showTile: (artifact: string) => void;
      /** A title put on the canvas with no press here, as another person's is. */
      readonly addNote: (at: {
        readonly x: number;
        readonly y: number;
      }) => void;
      /** Shows the artifact in a second tile beside the first. */
      readonly showBeside: (artifact: string) => void;
      /** Closes the artifact's tile and opens it again as a new one. */
      readonly reopenTile: (artifact: string) => void;
    };
  }
}
window.__phoneArtifactProbe = {
  serve: (url) => artifactBridge.serve(url),
  keyboard: (heightPx) => {
    document.documentElement.style.setProperty(
      "--keyboard-inset",
      `${String(heightPx)}px`,
    );
    setNativeKeyboardSnapshot(
      { open: heightPx > 0, transitioning: false },
      heightPx,
    );
  },
  back: answerClaimedSystemBack,
  showTile: (artifact) =>
    useEpicCanvasStore
      .getState()
      .setActiveTileTab(TAB_ID, PANE_ID, `${artifact}-instance`),
  addNote: ({ x, y }) =>
    canvasStore.addNote("theirs", { type: "title", x, y, text: "Their note" }),
  showBeside: (artifact) =>
    useEpicCanvasStore.getState().setMobileSecondaryTile(TAB_ID, {
      instanceId: `${artifact}-instance`,
      transient: false,
    }),
  reopenTile: (artifact) => {
    const tile = TILES.find(({ id }) => id === artifact);
    if (tile === undefined) throw new Error(`no artifact ${artifact}`);
    const { closeCanvasTab, openTileInPane } = useEpicCanvasStore.getState();
    closeCanvasTab(TAB_ID, PANE_ID, tile.instanceId);
    openTileInPane(TAB_ID, PANE_ID, tile, { mode: "permanent", index: null });
  },
};

function readObject(
  request: EpicReadArtifactObjectRequest,
): EpicReadArtifactObjectResponse {
  const bytes = bytesBySha.get(request.sha256);
  if (bytes === undefined) return { kind: "unavailable", reason: "missing" };
  if (request.want.kind !== "range")
    return {
      kind: "text",
      text: new TextDecoder().decode(bytes),
      mediaType: "text/html",
      networkPolicy: "https-only",
    };
  const { offset, length } = request.want;
  return {
    kind: "bytes",
    offset,
    bytesBase64: base64Of(bytes.slice(offset, offset + length)),
    totalBytes: bytes.length,
    mediaType: "text/html",
  };
}

const VERSION_DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_VERSION_AT = Date.parse("2026-12-20T12:30:00Z");
/** Three captures of the page, the newest being what the artifact serves now. */
function listVersions(request: {
  readonly artifactId: string;
}): EpicListHtmlArtifactVersionsResponse {
  const head = ARTIFACTS.find(({ id }) => id === request.artifactId)?.head;
  if (head === undefined)
    return { versions: [], nextCursor: null, currentVersionNumber: null };
  return {
    versions: [3, 2, 1].map((versionNumber) => ({
      id: `version-${String(versionNumber)}`,
      versionNumber,
      manifest: {
        files: head.files,
        capturedAt:
          versionNumber === 3
            ? head.capturedAt
            : FIRST_VERSION_AT + versionNumber * VERSION_DAY_MS,
      },
      entryPath: "index.html",
    })),
    nextCursor: null,
    currentVersionNumber: 3,
  };
}

let createdThreads = 0;
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "phone-artifact",
  extra: {
    "epic.readArtifactObject": readObject,
    "epic.listCommentThreads": () => ({ threads: [] }),
    "epic.listHtmlArtifactVersions": listVersions,
    "epic.createCommentThread": (request: CreateCommentThreadRequest) => {
      const threadId = `thread-${String((createdThreads += 1))}`;
      const { anchor, artifactId } = request;
      if (anchor?.kind === "element" || anchor?.kind === "canvas-point") {
        const { kind: anchorKind, ...where } = anchor;
        const thread = commentOn(threadId, request.content, {
          createdByUserId: USER_ID,
          anchorKind,
          ...where,
        });
        session.store.setState(({ commentThreads: { byArtifactId } }) => ({
          commentThreads: {
            byArtifactId: {
              ...byArtifactId,
              [artifactId]: [...(byArtifactId[artifactId] ?? []), thread],
            },
          },
        }));
      }
      return { threadId, commentId: `${threadId}-c1` };
    },
  },
});
const mockRunnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/phone-artifact",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "This computer",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});
// The mock declares `sandboxArtifacts` as null; a browser has no native scheme,
// so the frame would show a placeholder instead of the page.
const runnerHost = Object.assign(
  Object.create(MockRunnerHost.prototype) as MockRunnerHost,
  mockRunnerHost,
  { sandboxArtifacts: artifactBridge },
);
const queryClient = createPageQueryClient();

/** Holds the tile back until the host client has its request context. */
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
  return ready ? (
    <EpicSessionHostClientContext value={sessionHostClient}>
      {props.children}
    </EpicSessionHostClientContext>
  ) : null;
}

/**
 * The app's header needs the whole shell; its height is what a tile gives up. A
 * running call keeps the row the shell gives it then.
 */
function AppHeaderStandIn(): ReactNode {
  return useScreenFilledByTile() ? (
    <HeaderlessCallRow />
  ) : (
    <header className="flex h-12 shrink-0 items-center border-b px-3 text-ui-sm">
      Task name
    </header>
  );
}

export function PhoneArtifactTileFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ThemeProvider>
        <RequestContext>
          <EpicSessionContext value={session}>
            <EpicViewTabContext value={TAB_ID}>
              <CanvasArtifactFixtureProvider
                value={{
                  store: canvasStore,
                  treePath: "canvas",
                  user: { name: "You", color: "#4488cc" },
                  readSpan: (sha256, offset, length) => {
                    const bytes = bytesBySha.get(sha256);
                    return Promise.resolve(
                      bytes === undefined
                        ? { unavailable: "missing" }
                        : {
                            bytes: bytes.slice(offset, offset + length),
                            totalBytes: bytes.length,
                            mediaType: "text/html",
                          },
                    );
                  },
                  resolveOutsideReference: NO_OUTSIDE_REFERENCE,
                }}
              >
                <div className="flex h-safe-dvh w-full flex-col bg-canvas text-foreground">
                  <AppHeaderStandIn />
                  <TabHostProvider hostId={HOST_ID}>
                    <SnapshotLoadingProvider
                      value={{ snapshotLoaded: true, snapshotFetchError: null }}
                    >
                      <div className="relative min-h-0 flex-1">
                        <MobileEpicTileView epicId={EPIC_ID} tabId={TAB_ID} />
                        {FROM_CHAT ? (
                          <StableTileSurfaceHost
                            renderRecordBody={(environment) => (
                              <PhoneChatRecordBody
                                environment={environment}
                                tabId={TAB_ID}
                                artifacts={TILES.filter(
                                  ({ id }) => id === "pages" || id === "page",
                                )}
                              />
                            )}
                          />
                        ) : null}
                      </div>
                    </SnapshotLoadingProvider>
                  </TabHostProvider>
                </div>
              </CanvasArtifactFixtureProvider>
            </EpicViewTabContext>
          </EpicSessionContext>
        </RequestContext>
      </ThemeProvider>
    </FixtureProviders>
  );
}

const history = FROM_CHAT
  ? createPersistentMemoryHistory(
      `/epics/${EPIC_ID}/${TAB_ID}?focusPaneId=${PANE_ID}&focusTileInstanceId=${CHAT_TILE.instanceId}`,
      null,
    )
  : createMemoryHistory({ initialEntries: ["/"] });
const rootRoute = createRootRoute({ component: () => null });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/epics/$epicId/$tabId",
    }),
  ]),
  history,
});
void router.load();
// The task route's part in a step through history: the tile the address names
// comes on screen.
history.subscribe(() => {
  void router.load();
  const target = parseNestedFocusTargetFromHref(history.location.href);
  if (target?.tileInstanceId === undefined) return;
  useEpicCanvasStore
    .getState()
    .setActiveTileTab(TAB_ID, target.paneId, target.tileInstanceId);
});
const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(
  <RouterContextProvider router={router}>
    <PhoneArtifactTileFixture />
  </RouterContextProvider>,
);
