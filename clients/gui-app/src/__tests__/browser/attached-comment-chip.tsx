import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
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
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { listedBotRow } from "@/components/settings/environment/__tests__/listed-bot-row";
import { Toaster } from "@/components/ui/sonner";
import { openInSidePane } from "@/lib/bots-in-tasks/open-task-pane";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { NO_OUTSIDE_REFERENCE } from "@/lib/sandbox/artifact-serving";
import { ThemeProvider } from "@/providers/theme-provider";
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
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { mountFixturePage } from "./chat-tree-fixture-session";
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
import "@/index.css";
import "../../../../mobile/src/web/index.native.css";

/**
 * A COMMENT ATTACHED TO A BOT'S MESSAGE, in real Chrome: the task's real shell
 * with a bot's real chat in it, beside a canvas of two boards that lie far
 * apart and an HTML artifact of two long pages, neither open yet. `?column=1`
 * puts the task's left column beside them, and `?phone=1` is the installed app
 * on a phone.
 */
const PARAMS = new URLSearchParams(window.location.search);
const PHONE = PARAMS.has("phone");
const COLUMN = PARAMS.has("column");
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
      "<p>Choose how to pay</p><button>Pay now</button>",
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
const ARTIFACTS = [canvas, await releasePlan(["Ada", "Bob"])];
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
__setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
  setTimeout(() => {
    deliverChatSnapshot(callbacks, {
      id: chatId,
      title: CHAT_NODE.name,
      messages: moreMessages(["Go through the sign-up flow, please."]),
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
    };
  }
}
window.__attachedCommentProbe = {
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
  "epic.editComment": ({ content }: EditCommentRequest) => {
    listComment(content, Date.now());
    return { ok: true };
  },
});

mountFixturePage(() => (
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
));
