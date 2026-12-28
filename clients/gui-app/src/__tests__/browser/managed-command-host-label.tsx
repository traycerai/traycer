import { useEffect, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, domMax } from "motion/react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ChatManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import { BackgroundItemsPanel } from "@/components/chat/chat-background-items-panel";
import {
  ChatHostContext,
  ChatTranscriptProvider,
} from "@/components/chat/chat-transcript-context";
import { QueuedMessagePanel } from "@/components/chat/queued-message-surface";
import { AutonomousResumeSegment } from "@/components/chat/segments/autonomous-resume-segment";
import { ManagedCommandRestartSegment } from "@/components/chat/segments/managed-command-restart-segment";
import { ManagedCommandStartSegment } from "@/components/chat/segments/managed-command-start-segment";
import { courierWorker } from "@/components/courier/__tests__/courier-workers-fixture";
import { CourierWorkerList } from "@/components/courier/courier-working-line";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { ManagedCommandOutputTile } from "@/components/epic-canvas/renderers/managed-command-output-tile";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
} from "@/lib/host";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { __setManagedCommandOutputStreamClientFactoryForTests } from "@/providers/managed-command-output-stream-factory-override";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeManagedCommandOutputTileRef } from "@/stores/epics/canvas/tile-schema/managed-command-output-tile";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { installManagedCommandChatSession } from "@/stores/managed-commands/test-support/managed-command-chat-session";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * WHERE A SHELL RUNS, in real Chrome: the real chat surfaces of a chat on a
 * laptop whose monitor runs in a sandbox and whose worker and shell run on
 * another computer, and the output tile's details over a long command.
 *
 * - `?view=output` draws the output tile, and `?view=crowded` the transcript's
 *   shell cards and rows with the most their headers can hold; without it, the
 *   chat's surfaces.
 * - `?shell=1` makes the tile's command a plain shell instead of a monitor.
 * - `?theme=dark` draws the dark theme.
 */
const EPIC_ID = "host-label-epic";
const CHAT_ID = "host-label-chat";
const TAB_ID = "host-label-tab";
const LAPTOP = "host-laptop";
const SANDBOX = "host-sandbox";
const MINI = "host-mini";
const NOW = Date.now();
const query = new URLSearchParams(window.location.search);

const REMOTE_HOSTS = [
  {
    ...sandboxHostEntry(SANDBOX, null),
    label: "Host source checks and build comparison",
  },
  {
    ...sandboxHostEntry(MINI, null),
    label: "Studio-Mac-Mini.local",
    sandbox: null,
  },
];
// One identity across renders: a new fetcher rebuilds the host runtime.
const fetchRemoteHosts = () =>
  Promise.resolve({ kind: "hosts" as const, entries: REMOTE_HOSTS });

const LONG_COMMAND = Array.from(
  { length: 60 },
  (_, index) =>
    `step_${String(index + 1)}() { bash scripts/check-host-sources.sh "$1/reports" > "$evidence/step-${String(index + 1)}.log" 2>&1; }`,
).join("\n");

const CWD = "/var/lib/traycer/.traycer/epics/filler/scratch";

function command(overrides: Partial<ChatManagedCommand>): ChatManagedCommand {
  return {
    id: "monitor-sandbox",
    monitoring: true,
    description: "pinned Linux host source checks and build differential",
    command: LONG_COMMAND,
    cwd: CWD,
    cadence: { debounceMs: 1_000, maxWaitMs: 20_000, throttleMs: 300_000 },
    status: { state: "running", pid: 1767, startedAtMs: NOW - 541_000 },
    chatId: CHAT_ID,
    hostId: SANDBOX,
    relaunchOnHostRestart: false,
    createdAtMs: NOW - 541_000,
    updatedAtMs: NOW,
    ...overrides,
  };
}

function shell(overrides: Partial<ChatManagedCommand>): ChatManagedCommand {
  return command({ monitoring: false, cadence: null, ...overrides });
}

const MONITOR = command({});
const STOPPING = command({ id: "monitor-stopping", stopPending: true });
const PLAIN = shell({
  id: "shell-laptop",
  description: "type watcher",
  hostId: LAPTOP,
});
const COMMANDS = [
  MONITOR,
  shell({ id: "shell-mini", description: "dev server", hostId: MINI }),
  PLAIN,
];

const queryClient = createPageQueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: LAPTOP,
    websocketUrl: "ws://127.0.0.1:9/host-label",
    version: "2.0.0",
    pid: 1,
    systemHostName: "Studio-MacBook-Pro.local",
    displayName: "Studio-MacBook-Pro.local",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "host-label",
  extra: {},
});
const SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: null,
  factories: silentLaneFactories(),
  writeCommand: null,
});

SESSION.store.setState({
  chats: {
    allIds: [CHAT_ID],
    byId: {
      [CHAT_ID]: chatProjection(CHAT_ID, {
        title: "Filler bot",
        hostId: LAPTOP,
        chatKind: "bot",
      }),
    },
  },
});

const chatSession = installManagedCommandChatSession({
  epicId: EPIC_ID,
  chatId: CHAT_ID,
  hostId: LAPTOP,
});
chatSession.setConnectionStatus("open");
chatSession.setCommands(
  query.get("view") === "crowded" ? [MONITOR, STOPPING, PLAIN] : COMMANDS,
);

const OUTPUT_COMMAND = query.get("shell") === "1" ? shell({}) : MONITOR;
__setManagedCommandOutputStreamClientFactoryForTests(
  (_epicId, _commandId, callbacks) => {
    queueMicrotask(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onSnapshot({
        command: OUTPUT_COMMAND,
        lines: [
          { channel: "stdout", text: "git version 2.43.0", atMs: NOW },
          { channel: "stdout", text: "Linux x86_64", atMs: NOW },
        ],
        start: { segmentId: "seg-1", byteOffset: 0 },
        reachedStart: true,
      });
    });
    return {
      loadOlder: () => undefined,
      resnapshot: () => undefined,
      close: () => undefined,
      streamMethodSupport: {
        getMethodSupport: () => "supported",
        subscribeMethodSupport: () => () => undefined,
      },
    };
  },
);

const OUTPUT_NODE = makeManagedCommandOutputTileRef({
  commandId: OUTPUT_COMMAND.id,
  hostId: SANDBOX,
});
useEpicCanvasStore.setState({
  tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Filler" } },
  openTabOrder: [TAB_ID],
  activeTabId: TAB_ID,
});
useEpicCanvasStore.getState().openTileInTab(TAB_ID, OUTPUT_NODE);
useSettingsStore
  .getState()
  .setTheme(query.get("theme") === "dark" ? "dark" : "light");

const noop = (): null => null;

function StartCard(props: {
  readonly commandId: string;
  readonly deleted: boolean;
}): ReactNode {
  return (
    <div data-testid={`start-card-${props.commandId}`}>
      <ManagedCommandStartSegment
        id={`start-card-${props.commandId}`}
        managedCommand={{
          event: "started",
          commandId: props.commandId,
          description: MONITOR.description,
          monitoring: true,
          cwd: MONITOR.cwd,
          hostId: SANDBOX,
          deleted: props.deleted,
        }}
        command={MONITOR.command}
        variant="card"
        headerFindUnitId={null}
      />
    </div>
  );
}

/** The usual card: a shell with a short name, on the chat's own host. */
function PlainCard(): ReactNode {
  return (
    <div data-testid="start-plain">
      <ManagedCommandStartSegment
        id="start-plain"
        managedCommand={{
          event: "started",
          commandId: PLAIN.id,
          description: PLAIN.description,
          monitoring: false,
          cwd: PLAIN.cwd,
          hostId: LAPTOP,
        }}
        command={PLAIN.command}
        variant="card"
        headerFindUnitId={null}
      />
    </div>
  );
}

function Crowded(props: { readonly variant: "card" | "row" }): ReactNode {
  const { variant } = props;
  return (
    <>
      <div data-testid={`start-${variant}`}>
        <ManagedCommandStartSegment
          id={`start-${variant}`}
          managedCommand={{
            event: "started",
            commandId: STOPPING.id,
            description: STOPPING.description,
            monitoring: true,
            cwd: STOPPING.cwd,
            hostId: SANDBOX,
          }}
          command={STOPPING.command}
          variant={variant}
          headerFindUnitId={null}
        />
      </div>
      <div data-testid={`restart-${variant}`}>
        <ManagedCommandRestartSegment
          id={`restart-${variant}`}
          restart={{
            event: "restarted",
            commandId: "monitor-deleted",
            description: MONITOR.description,
            monitoring: true,
            hostId: SANDBOX,
            effectiveCommand: LONG_COMMAND,
            effectiveCwd: CWD,
            commandChanged: true,
            cwdChanged: true,
            outcome: {
              state: "exited",
              exitCode: null,
              signal: null,
              exitedAtMs: NOW,
            },
            deleted: true,
          }}
          variant={variant}
          headerFindUnitId={null}
        />
      </div>
      <div data-testid={`resume-${variant}`}>
        <AutonomousResumeSegment
          variant={variant}
          ending={null}
          folded={[]}
          triggers={[
            {
              kind: "monitor",
              blockId: `resume-${variant}`,
              title: MONITOR.description,
              status: "completed",
              summary:
                "All 214 host source checks passed; the build comparison found no differences against the pinned image",
              live: false,
              outputFile: null,
              mcp: null,
              managedCommand: {
                commandId: MONITOR.id,
                monitoring: true,
                hostId: SANDBOX,
              },
              conversationMessage: null,
            },
          ]}
        />
      </div>
    </>
  );
}

function CrowdedCards(): ReactNode {
  return (
    <ChatTranscriptProvider
      value={{ chatId: CHAT_ID, hostId: LAPTOP, payerHostId: LAPTOP }}
    >
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 p-4">
        <PlainCard />
        <Crowded variant="card" />
        <Crowded variant="row" />
      </div>
    </ChatTranscriptProvider>
  );
}

function Queue(): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <QueuedMessagePanel
      queue={{
        status: "running",
        items: [
          {
            kind: "managed-command",
            queueItemId: "queued-monitor",
            commandId: MONITOR.id,
            hostId: SANDBOX,
            description: MONITOR.description,
            monitoring: true,
            delivery: "next_turn",
            targetTurnId: null,
            status: "pending",
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      }}
      activeTurnStatus="running"
      canAct
      readOnly={false}
      editingQueueItemId={null}
      scrollRegionMaxHeightClass="max-h-96"
      separated={false}
      open={open}
      onOpenChange={setOpen}
      onEdit={noop}
      onCancel={noop}
      onAbortSteer={noop}
      onReorder={noop}
      onLegacyResume={null}
      onSteerNow={noop}
    />
  );
}

function ChatSurfaces(): ReactNode {
  return (
    <ChatTranscriptProvider
      value={{ chatId: CHAT_ID, hostId: LAPTOP, payerHostId: LAPTOP }}
    >
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4">
        <StartCard commandId={MONITOR.id} deleted={false} />
        <StartCard commandId="monitor-deleted" deleted />
        <Queue />
        <CourierWorkerList
          epicId={EPIC_ID}
          chatId={CHAT_ID}
          list="working"
          listId="host-label-workers"
          workers={[
            courierWorker("worker-mini", {
              title: "Graph streamed: position, bar and play",
              hostId: MINI,
              harnessId: "claude",
            }),
          ]}
          stopTargets={[]}
          self={{
            id: CHAT_ID,
            title: "Filler bot",
            activity: "turn",
            hostId: LAPTOP,
          }}
          surface="dock"
        />
        <BackgroundItemsPanel
          items={[]}
          epicId={EPIC_ID}
          chatId={CHAT_ID}
          viewTabId={TAB_ID}
          canAct
          readOnly={false}
          pendingStopTaskIds={new Set()}
          stopAllPending={false}
          sessionStopPending={false}
          turnActive={false}
          scrollRegionMaxHeightClass="max-h-96"
          separated={false}
          onItemClick={noop}
          onStopItem={noop}
          onStopAll={noop}
          onStopSession={noop}
        />
      </div>
    </ChatTranscriptProvider>
  );
}

function OutputTile(): ReactNode {
  return (
    <div className="flex h-safe-dvh w-full flex-col">
      <ManagedCommandOutputTile
        node={OUTPUT_NODE}
        viewTabId={TAB_ID}
        tileId="host-label-pane"
        epicId={EPIC_ID}
      />
    </div>
  );
}

export function HostLabelFixture(): ReactNode {
  const binding = useHostBinding();
  useEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
  }, [binding]);
  return (
    <TabHostProvider hostId={LAPTOP}>
      <div className="min-h-safe-svh w-full bg-canvas text-foreground">
        {query.get("view") === "output" ? (
          <OutputTile />
        ) : (
          <ChatHostContext value={LAPTOP}>
            {query.get("view") === "crowded" ? (
              <CrowdedCards />
            ) : (
              <ChatSurfaces />
            )}
          </ChatHostContext>
        )}
      </div>
    </TabHostProvider>
  );
}

mountFixturePage(() => (
  <QueryClientProvider client={queryClient}>
    <RunnerHostProvider runnerHost={runnerHost}>
      <HostRuntimeProvider
        registry={hostRpcRegistry}
        messengerFactory={messengerFactory}
        invalidator={null}
        requestId={null}
        remoteFetcher={fetchRemoteHosts}
        fallback={<div data-fixture-runtime-fallback />}
      >
        <LazyMotion features={domMax}>
          <ThemeProvider>
            <TooltipProvider>
              <EpicSessionContext value={SESSION}>
                <HostLabelFixture />
              </EpicSessionContext>
            </TooltipProvider>
          </ThemeProvider>
        </LazyMotion>
      </HostRuntimeProvider>
    </RunnerHostProvider>
  </QueryClientProvider>
));
