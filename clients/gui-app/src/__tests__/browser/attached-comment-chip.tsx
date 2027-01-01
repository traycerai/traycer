import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  BrowserAnnotationRecord,
  CanvasElementCapture,
} from "@traycer/protocol/persistence/epic/messages";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type {
  CommentThreadWire,
  EditCommentRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import { openProofCanvas } from "@/components/canvas-artifact/canvas-proof-fixture";
import { CanvasArtifactFixtureProvider } from "@/components/canvas-artifact/canvas-surface-context";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { EpicMobileSwitcherTrigger } from "@/components/epic-canvas/mobile/epic-mobile-header-actions";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { findHostedTileElement } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  EpicSurfaceRoute,
  OnActiveEpicSurface,
} from "@/components/epic-tabs/epic-surface-route";
import { listedBotRow } from "@/components/settings/environment/__tests__/listed-bot-row";
import { Toaster } from "@/components/ui/sonner";
import { openInSidePane } from "@/lib/bots-in-tasks/open-task-pane";
import { base64ToBytes } from "@/lib/composer/image-base64";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { NO_OUTSIDE_REFERENCE } from "@/lib/sandbox/artifact-serving";
import { ThemeProvider } from "@/providers/theme-provider";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { normalizeEpicFocusSearch } from "@/routes/epic-route-search";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import {
  artifactOf,
  FixtureArtifactBridge,
  readStoredObject,
  readStoredSpan,
  storeFiles,
  type ServedFile,
} from "./artifact-files-fixture";
import { RouteSync } from "./attached-comment-route-sync";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { setMessageButtonPositionFromLocation } from "./chat-tree-fixture-session";
import {
  deliverChatSnapshot,
  EPIC_ID,
  HOST_ID,
  moreMessages,
  newBotMessengerFactory,
  OPEN_SESSION,
  OWNER_ID,
  runnerHost,
  stubChatStreamClient,
} from "./new-bot-chat-support";
import { RequestContext, SessionHostClient } from "./new-bot-chat-views";
import { createPageQueryClient } from "./page-query-client";
import { placeTask } from "./shell-task";
import "@/lib/theme-applier";

/**
 * A COMMENT ATTACHED TO A BOT'S MESSAGE, in real Chrome: the task's real shell
 * with a bot's real chat in it, beside a canvas of two boards that lie far
 * apart and an HTML artifact of two long pages, neither open yet. `?column=1`
 * puts the task's left column beside them, and `?phone=1` is the installed app
 * on a phone. The page is on the task's own route, which follows the tile in
 * front as in the app. `?sent=` puts comments in a sent message, halfway up a long chat:
 * `one` on the canvas; `several` on the canvas, the HTML artifact and a page of
 * the built-in browser; `lost` on an element without an id, made on a revision
 * this device does not know.
 */
const PARAMS = new URLSearchParams(window.location.search);
const PHONE = PARAMS.has("phone");
const COLUMN = PARAMS.has("column");
const SENT = PARAMS.get("sent");
// The installed app's stylesheet switches every width breakpoint off.
await (PHONE
  ? import("../../../../mobile/src/web/index.native.css")
  : import("@/index.css"));
const CHAT_ID = "release-helper";
const TAB_ID = "attached-comment-tab";
const CHAT_NODE = {
  id: CHAT_ID,
  instanceId: "release-helper-instance",
  type: "chat",
  name: "Release helper",
  hostId: HOST_ID,
} as const;

const STYLE = `<style>html,body{margin:0}body{font:16px/1.5 sans-serif;padding:24px;background:#fff;color:#111}h1{font-size:26px}section{padding:16px 0;border-top:1px solid #ddd}button{font:inherit;padding:8px 16px}</style>`;
function htmlPage(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>${STYLE}</head><body><h1>${title}</h1>${body}</body></html>`;
}
const SECTIONS = Array.from(
  { length: 16 },
  (_unused, index) =>
    `<section><h2>Step ${String(index + 1)}</h2><p>What step ${String(index + 1)} of the release does, in a sentence.</p></section>`,
).join("");

const canvas = artifactOf(
  "canvas",
  "canvas",
  "Sign-up flow",
  await storeFiles({
    "boards/start.html": htmlPage("Start", "<p>Welcome</p>"),
    "boards/payment.html": htmlPage(
      "Payment",
      '<p>Choose how to pay</p><button data-tid="pay">Pay now</button>',
    ),
  }),
);
/**
 * The HTML artifact, its first page listing `approvers` in rows alike. Each row
 * has a Traycer id, and the button in it has none.
 */
async function releasePlan(
  approvers: readonly string[],
): Promise<ArtifactProjection> {
  const rows = approvers.map(
    (name) => `<li data-tid="row-${name}">${name} <button>Open</button></li>`,
  );
  return artifactOf(
    "page",
    "html",
    "Release plan",
    await storeFiles({
      "index.html": htmlPage(
        "Release plan",
        `<nav><a href="rollback.html">Rollback</a></nav><ul>${rows.join("")}</ul>${SECTIONS}`,
      ),
      "rollback.html": htmlPage("Rollback", SECTIONS),
    }),
  );
}
const ARTIFACTS = [
  canvas,
  await releasePlan(["Ada", "Bob"]),
  // A document the comment has nothing to do with.
  ...(PARAMS.has("notes")
    ? [
        artifactOf(
          "notes",
          "html",
          "Sign-up notes",
          await storeFiles({
            "index.html": htmlPage("Sign-up notes", "<p>Ask Ada.</p>"),
          }),
        ),
      ]
    : []),
];
const canvasStore = openProofCanvas(canvas.id, {
  v: 1,
  title: canvas.title,
  pages: [{ id: "flow", name: "Flow", pos: "0" }],
  boards: {
    "boards/start.html": {
      x: 0,
      y: 0,
      w: 640,
      h: 480,
      title: "Start",
      page: "flow",
      pos: "0",
    },
    "boards/payment.html": {
      x: 4000,
      y: 2400,
      w: 640,
      h: 480,
      title: "Payment",
      page: "flow",
      pos: "1",
    },
  },
  notes: {},
  order: ["boards/start.html", "boards/payment.html"],
  extra: {},
});

/** A picture as a comment carries one: a few plain shapes in `color`. */
async function smallPicture(
  color: string,
): Promise<{ readonly hash: string; readonly base64: string }> {
  const drawing = document.createElement("canvas");
  drawing.width = 240;
  drawing.height = 200;
  const context = drawing.getContext("2d");
  if (context === null) throw new Error("nothing draws the picture");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 240, 200);
  context.fillStyle = color;
  context.fillRect(20, 24, 200, 48);
  context.fillRect(20, 136, 96, 40);
  context.fillStyle = "#d4d4d8";
  context.fillRect(20, 92, 160, 12);
  context.fillRect(20, 112, 120, 12);
  const base64 = drawing.toDataURL("image/png").split(",")[1];
  const bytes = base64ToBytes(base64);
  if (bytes === null) throw new Error("the picture has no bytes");
  return { hash: await sha256Hex(bytes), base64 };
}

const PICTURES = {
  blue: await smallPicture("#2563eb"),
  green: await smallPicture("#16a34a"),
  orange: await smallPicture("#ea580c"),
  violet: await smallPicture("#7c3aed"),
};

/** What a comment keeps of the element it is on. */
function capturedElement(input: {
  readonly selector: string;
  readonly tagName: string;
  readonly text: string;
  readonly tid: string | null;
}): CanvasElementCapture {
  return {
    selector: input.selector,
    tagName: input.tagName,
    elementId: null,
    classNames: [],
    textPreview: input.text,
    ariaRole: null,
    accessibleName: null,
    boundingBox: {
      x: 0,
      y: 0,
      width: 120,
      height: 32,
      top: 0,
      right: 120,
      bottom: 32,
      left: 0,
    },
    computedStyles: [],
    sourceRange: null,
    tid: input.tid,
    textRange: null,
  };
}

function artifactComment(input: {
  readonly artifact: Pick<ArtifactProjection, "id" | "title">;
  readonly boardPath: string;
  readonly comment: string;
  readonly element: CanvasElementCapture;
  readonly picture: keyof typeof PICTURES;
}): BrowserAnnotationRecord {
  return {
    kind: "browser-annotation",
    annotationId: `sent-${input.picture}`,
    source: {
      kind: "canvas",
      artifactId: input.artifact.id,
      artifactTitle: input.artifact.title,
      boardPath: input.boardPath,
      canvasPage: null,
    },
    capturedAt: 1,
    comment: input.comment,
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [input.element],
    imageFileName: `${input.picture}.png`,
    imageHash: PICTURES[input.picture].hash,
    droppedElementCount: 0,
  };
}

const BROWSER_PAGE = {
  tabId: "sent-browser-tab",
  sessionId: "sent-browser-session",
  origin: "https://example.com",
  pageUrl: "https://example.com/",
  pageTitle: "Example Domain",
};

/** The comments of the sent message, by what `?sent=` asks for. */
function sentComments(kind: string): BrowserAnnotationRecord[] {
  const pay = artifactComment({
    artifact: canvas,
    boardPath: "boards/payment.html",
    comment: "Make this button bigger",
    element: capturedElement({
      selector: "body > button",
      tagName: "button",
      text: "Pay now",
      tid: "pay",
    }),
    picture: "blue",
  });
  if (kind === "one") return [pay];
  const releasePage = ARTIFACTS[1];
  if (kind === "lost")
    return [
      artifactComment({
        artifact: releasePage,
        boardPath: "index.html",
        comment: "Say this more simply",
        element: capturedElement({
          selector: "body > section:nth-of-type(2) > p",
          tagName: "p",
          text: "An older sentence",
          tid: null,
        }),
        picture: "orange",
      }),
    ];
  if (kind !== "several") throw new Error(`no sent message for ${kind}`);
  return [
    artifactComment({
      artifact: canvas,
      boardPath: "boards/start.html",
      comment: "Greet people by name",
      element: capturedElement({
        selector: "body > p",
        tagName: "p",
        text: "Welcome",
        tid: null,
      }),
      picture: "green",
    }),
    pay,
    artifactComment({
      artifact: releasePage,
      boardPath: "index.html",
      comment: "Name who approves second",
      element: capturedElement({
        selector: "body > ul > li:nth-of-type(1)",
        tagName: "li",
        text: "Ada Open",
        tid: "row-Ada",
      }),
      picture: "orange",
    }),
    {
      kind: "browser-annotation",
      annotationId: "sent-violet",
      ...BROWSER_PAGE,
      source: { kind: "browser", ...BROWSER_PAGE },
      capturedAt: 1,
      comment: "Match this heading",
      counts: { elements: 1, regions: 0, strokes: 0 },
      elements: [],
      imageFileName: "violet.png",
      imageHash: PICTURES.violet.hash,
      droppedElementCount: 0,
    },
  ];
}

const said = (lead: string, count: number): string[] =>
  Array.from(
    { length: count },
    (_unused, index) =>
      `${lead} ${String(index + 1)}: check that the sign-up flow still reads well from the first screen to the last.`,
  );

/** The sent message with comments, with enough around it to scroll. */
function sentChat(kind: string): Chat["messages"] {
  const earlier = said("Earlier note", 10);
  return moreMessages([
    ...earlier,
    "Please go through these.",
    ...said("Later note", 7),
  ]).map((message, index) =>
    index === earlier.length && message.role === "user"
      ? {
          ...message,
          message: {
            ...message.message,
            browserAnnotations: sentComments(kind),
          },
        }
      : message,
  );
}

const CHAT_MESSAGES =
  SENT === null
    ? moreMessages(["Go through the sign-up flow, please."])
    : sentChat(SENT);

/** Lists one comment, on Ada's row of the HTML artifact, with this text. */
function listComment(content: JsonContent, updatedAt: number | null): void {
  const thread: CommentThreadWire = {
    threadId: "approver-comment",
    resolved: false,
    createdAt: 1,
    comments: [
      {
        commentId: "approver-comment-1",
        content,
        createdAt: 1,
        updatedAt,
        author: { userId: OWNER_ID, fallbackHandle: "You" },
      },
    ],
    data: {
      createdByUserId: OWNER_ID,
      anchorKind: "element",
      artboard: "index.html",
      elementId: "row-Ada",
      label: "Ada",
    },
  };
  OPEN_SESSION.store.setState({
    commentThreads: { byArtifactId: { page: [thread] } },
  });
}

function setArtifacts(artifacts: readonly ArtifactProjection[]): void {
  OPEN_SESSION.store.setState({
    durabilityStatus: "local",
    recordsTransportStatus: "open",
    artifactRecordMode: WHOLE_LIST_MODE,
    artifactRecordDisplayMode: WHOLE_LIST_MODE,
    statusAuthorityEpoch: WHOLE_LIST_MODE.authorityEpoch,
    artifacts: {
      allIds: artifacts.map(({ id }) => id),
      byId: Object.fromEntries(artifacts.map((row) => [row.id, row])),
    },
  });
}
setArtifacts(ARTIFACTS);
OPEN_SESSION.store.getState().applyChatRecords(
  [
    {
      ...listedBotRow({
        chatId: CHAT_ID,
        ownerUserId: OWNER_ID,
        originHostId: HOST_ID,
        title: CHAT_NODE.name,
      }),
      oldHistory: { version: 1, state: "new" },
    },
  ],
  null,
);
if (PARAMS.has("notes")) {
  // The phone's list of tiles, which a second side opens on, sorts the
  // artifacts by their places in the task's tree.
  const { tree } = OPEN_SESSION.store.getState();
  OPEN_SESSION.store.setState({
    tree: {
      rootIds: [...tree.rootIds, ...ARTIFACTS.map(({ id }) => id)],
      childrenByParent: tree.childrenByParent,
      nodeById: {
        ...tree.nodeById,
        ...Object.fromEntries(
          ARTIFACTS.map((row) => [
            row.id,
            {
              id: row.id,
              parentId: null,
              title: row.title,
              type: row.kind,
              status: row.status,
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
            },
          ]),
        ),
      },
    },
  });
}
__setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
  setTimeout(() => {
    deliverChatSnapshot(callbacks, {
      id: chatId,
      title: CHAT_NODE.name,
      messages: CHAT_MESSAGES,
      finished: true,
    });
  }, 0);
  return stubChatStreamClient;
});

recordNegotiatedHostManifest(HOST_ID, {
  "epic.createCommentThread": { major: 1, minor: 3 },
});

placeTask({
  epicId: EPIC_ID,
  tabId: TAB_ID,
  paneId: "attached-comment-pane",
  node: CHAT_NODE,
});
if (PHONE) {
  setMobileApp(true);
  setMobileAppPlatform("ios");
  setPhoneLayoutOnly(true);
}

/** The tile instance the route's focus restore last ran for. */
let settledTile: string | null = null;
const noteSettledTile = (tileInstanceId: string | null): void => {
  settledTile = tileInstanceId;
};

/** The tiles of the task's tab, by instance. */
const tiles = () =>
  Object.values(
    useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId ??
      {},
  ).filter((tile) => tile !== undefined);

const indexLane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
function holdLookUps(): void {
  indexLane.upsert([
    entryOf(canvas.id, { kind: "canvas", title: canvas.title }),
  ]);
  const session = indexSessionOnLane(EPIC_ID, indexLane);
  getEpicSessionController().readArtifactIndexSession = (epicId) =>
    epicId === EPIC_ID ? session : null;
}
/** Lets what the app has sent reach the serving computer, and answers it. */
async function answerLookUp(): Promise<boolean> {
  await Promise.resolve();
  indexLane.flush();
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  return indexLane.session
    .sentOfKind("pin")
    .some((frame) => frame.pins.some((pin) => pin.artifactId === canvas.id));
}

const artifactBridge = new FixtureArtifactBridge();
// The mock declares `sandboxArtifacts` as null, and a frame would show a
// placeholder instead of the page.
const runner = Object.assign(
  Object.create(MockRunnerHost.prototype) as MockRunnerHost,
  runnerHost,
  {
    sandboxArtifacts: artifactBridge,
    // The desktop app's window, which edits a canvas.
    ...(PHONE ? {} : { menu: { platform: "darwin" } }),
  },
);

declare global {
  interface Window {
    __attachedCommentProbe?: {
      readonly serve: (url: string) => Promise<ServedFile>;
      /** Opens the artifact beside the chat, as the task's column does. */
      readonly openArtifact: (id: string) => void;
      /** Takes the artifact out of the task, as another person's delete does. */
      readonly removeArtifact: (id: string) => void;
      /** Writes the first page anew, its two approvers the other way round. */
      readonly swapApprovers: () => Promise<void>;
      /** What the one comment on the page says from now on. */
      readonly commentSays: (text: string) => void;
      /** Attaches a comment on the canvas to the message being written. */
      readonly attachComment: () => void;
      /**
       * The artifact of the tile the route last moved to, once the route's
       * keyboard focus restore for that move has run.
       */
      readonly settledArtifact: () => string | null;
      /** The artifact of the tile that holds the keyboard focus. */
      readonly focusedArtifact: () => string | null;
      /**
       * Reads the task through the index lane from now on, whose computer
       * answers nothing until `answerLookUp`.
       */
      readonly holdLookUps: () => void;
      /** Answers, and says whether the canvas was asked about. */
      readonly answerLookUp: () => Promise<boolean>;
    };
  }
}
window.__attachedCommentProbe = {
  holdLookUps,
  answerLookUp,
  attachComment: () =>
    useComposerDraftStore
      .getState()
      .addBrowserAnnotation(
        { epicId: EPIC_ID, chatId: CHAT_ID },
        sentComments("one")[0],
      ),
  settledArtifact: () =>
    tiles().find((tile) => tile.instanceId === settledTile)?.id ?? null,
  focusedArtifact: () =>
    tiles().find((tile) => {
      const element =
        findHostedTileElement(document, tile.instanceId) ??
        document.querySelector(
          `[data-tab-instance-id="${tile.instanceId}"][data-selected="true"]`,
        );
      return element?.contains(document.activeElement) === true;
    })?.id ?? null,
  serve: (url) => artifactBridge.serve(url),
  openArtifact: (id) => {
    const artifact = ARTIFACTS.find((row) => row.id === id);
    if (artifact === undefined) throw new Error(`no artifact ${id}`);
    openInSidePane(
      EPIC_ID,
      makeOpenableNodeRef({
        id,
        instanceId: `${id}-instance`,
        type: artifact.kind,
        name: artifact.title,
        hostId: HOST_ID,
      }),
    );
  },
  removeArtifact: (id) =>
    setArtifacts(ARTIFACTS.filter((artifact) => artifact.id !== id)),
  swapApprovers: async () =>
    setArtifacts([canvas, await releasePlan(["Bob", "Ada"])]),
  commentSays: (text) =>
    listComment(
      {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      Date.now(),
    ),
};

const queryClient = createPageQueryClient();
const messengerFactory = newBotMessengerFactory("attached-comment", {
  "epic.readArtifactObject": readStoredObject,
  "epic.listCommentThreads": () => ({ threads: [] }),
  "epic.readChatAttachment": ({ hash }) => {
    const picture = Object.values(PICTURES).find((made) => made.hash === hash);
    return picture === undefined
      ? { ok: false, reason: "missing" }
      : { ok: true, bytesBase64: picture.base64, mediaType: "image/png" };
  },
  "epic.editComment": ({ content }: EditCommentRequest) => {
    listComment(content, Date.now());
    return { ok: true };
  },
});

const page = () => (
  <FixtureProviders
    queryClient={queryClient}
    runnerHost={runner}
    messengerFactory={messengerFactory}
  >
    <ThemeProvider>
      <RequestContext>
        <SessionHostClient>
          <EpicSessionContext value={OPEN_SESSION}>
            <EpicViewTabContext value={TAB_ID}>
              <TabHostProvider hostId={HOST_ID}>
                <CanvasArtifactFixtureProvider
                  value={{
                    store: canvasStore,
                    treePath: "canvas",
                    user: { name: "You", color: "#4488cc" },
                    readSpan: readStoredSpan,
                    resolveOutsideReference: NO_OUTSIDE_REFERENCE,
                  }}
                >
                  <EpicSurfaceRoute epicId={EPIC_ID} tabId={TAB_ID}>
                    <OnActiveEpicSurface>
                      <RouteSync
                        epicId={EPIC_ID}
                        tabId={TAB_ID}
                        onSettled={noteSettledTile}
                      />
                    </OnActiveEpicSurface>
                  </EpicSurfaceRoute>
                  <RootDndProvider>
                    <div className="flex h-safe-dvh w-full flex-col bg-canvas text-foreground">
                      {PHONE ? (
                        <header className="flex shrink-0 justify-end border-b px-2">
                          <EpicMobileSwitcherTrigger tabId={TAB_ID} />
                        </header>
                      ) : null}
                      <div className="flex min-h-0 flex-1">
                        {COLUMN ? (
                          <EpicSidebarColumn
                            epicId={EPIC_ID}
                            tabId={TAB_ID}
                            side="left"
                          />
                        ) : null}
                        <EpicShell epicId={EPIC_ID} tabId={TAB_ID} />
                        <StableTileSurfaceHost
                          renderRecordBody={renderHostedChatSurfaceBody}
                        />
                      </div>
                    </div>
                  </RootDndProvider>
                </CanvasArtifactFixtureProvider>
              </TabHostProvider>
            </EpicViewTabContext>
          </EpicSessionContext>
        </SessionHostClient>
        <Toaster />
      </RequestContext>
    </ThemeProvider>
  </FixtureProviders>
);

const rootRoute = createRootRoute({ component: page });
const taskRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/epics/$epicId/$tabId",
  validateSearch: normalizeEpicFocusSearch,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([taskRoute]),
  // Only this history has the controller that lets a move between tiles
  // navigate.
  history: createPersistentMemoryHistory(`/epics/${EPIC_ID}/${TAB_ID}`, null),
});
const container = document.getElementById("root");
if (container === null) throw new Error("no #root");
setMessageButtonPositionFromLocation();
createRoot(container).render(<RouterProvider router={router} />);
