import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type MessengerFactory,
  type HostRpcRegistry,
} from "@/lib/host";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  createChatDraft,
  readChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { createPageQueryClient } from "./page-query-client";
import {
  EPIC_ID,
  HOST_ID,
  newBotMessengerFactory,
  newBotProbe,
  OPEN_SESSION,
  OWNER_ID,
  runnerHost,
} from "./new-bot-chat-support";
import { BotsList, RequestContext, ShownTile } from "./new-bot-chat-views";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A NEW BOT TAB'S FIRST SEND, in real Chrome.
 *
 * Mounts the real draft tile and, once its tab turns into the chat, the real
 * chat through the surface host, over the real draft, canvas, task and chat
 * session stores. The host's answers and the chat's stream are fakes, each
 * given when the spec asks (`window.__newBotProbe`).
 */

const DRAFT_INSTANCE_ID = "inst-new-bot-first-send";

const messengerFactory: MessengerFactory<HostRpcRegistry> =
  newBotMessengerFactory("new-bot-first-send", {});

const savedId = sessionStorage.getItem("new-bot-draft");
const restored = savedId ? await readChatDraft(OWNER_ID, savedId) : undefined;
const draft =
  restored ??
  (await createChatDraft(
    {
      userId: OWNER_ID,
      epicId: EPIC_ID,
      hostId: HOST_ID,
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    null,
  ));
sessionStorage.setItem("new-bot-draft", draft.id);
const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
useEpicCanvasStore.getState().prepareOpenBotsPaneTileFocusTarget(VIEW_TAB_ID, {
  type: "chat-draft",
  id: draft.id,
  instanceId: DRAFT_INSTANCE_ID,
  hostId: HOST_ID,
  name: "New bot",
});

const queryClient = createPageQueryClient();
const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");

const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <EpicSessionContext value={OPEN_SESSION}>
                    <TabHostProvider hostId={HOST_ID}>
                      <div className="task-ground-scope canvas-token-scope relative flex h-safe-dvh w-full bg-canvas text-foreground">
                        <aside className="w-1/4 overflow-y-auto px-2 max-md:hidden">
                          <SnapshotLoadingProvider
                            value={{
                              snapshotLoaded: true,
                              snapshotFetchError: null,
                            }}
                          >
                            <EpicViewTabContext value={VIEW_TAB_ID}>
                              <BotsList viewTabId={VIEW_TAB_ID} />
                            </EpicViewTabContext>
                          </SnapshotLoadingProvider>
                        </aside>
                        <div className="relative h-full min-w-0 flex-1">
                          <ShownTile viewTabId={VIEW_TAB_ID} />
                        </div>
                        <StableTileSurfaceHost
                          renderRecordBody={renderHostedChatSurfaceBody}
                        />
                      </div>
                    </TabHostProvider>
                  </EpicSessionContext>
                </TooltipProvider>
              </LazyMotion>
            </RequestContext>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});

const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

createRoot(container).render(<RouterProvider router={router} />);

window.__newBotProbe = newBotProbe;
