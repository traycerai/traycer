import { LazyMotion, domAnimation } from "motion/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SessionImportScanServerFrame } from "@traycer/protocol/host/session-import/scan";
import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  type ProviderAuth,
  type ProviderCliState,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { setSessionImportStartHandle } from "@/components/session-import/session-import-run-handle";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import {
  StreamRuntimeContext,
  type StreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  progressEntryFrom,
  useSessionImportRunStore,
} from "@/stores/session-import/session-import-run-store";
import { createPageQueryClient } from "./page-query-client";
import { settingsHostHandlers } from "./settings-modal-handlers";

/**
 * A computer with every agent there is, eight of them installed, and sixty
 * earlier sessions, for the setup to read.
 */
const HOST_ID = "first-run-fixture";
const HOUR = 60 * 60 * 1000;

const SIGNED_IN = new Set<ProviderId>([
  "claude-code",
  "codex",
  "antigravity",
  "opencode",
  "cursor",
]);
const SIGNED_OUT = new Set<ProviderId>(["copilot", "droid", "amp"]);
const turnedOn = new Set<ProviderId>([...SIGNED_IN, "traycer"]);

function authOf(providerId: ProviderId): ProviderAuth {
  const status = SIGNED_IN.has(providerId)
    ? "authenticated"
    : "unauthenticated";
  return { status, badgeText: null, label: null, detail: null };
}

function agent(providerId: ProviderId): ProviderCliState {
  const installed = SIGNED_IN.has(providerId) || SIGNED_OUT.has(providerId);
  return {
    providerId,
    packId: null,
    enabled: turnedOn.has(providerId),
    disabledBy: null,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    selected: { kind: "bundled" },
    candidates: installed
      ? [
          {
            kind: "path",
            path: `/usr/local/bin/${providerId}`,
            version: "2.1.0",
            available: true,
            versionPending: false,
          },
        ]
      : [],
    auth: authOf(providerId),
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    profiles: [],
  };
}

const WORK = {
  "shop-web": [
    "Fix the login page on phones",
    "Add dark mode",
    "Write the release notes",
    "Clean up old feature flags",
    "Move the cart to the new layout",
    "Make the product photos load faster",
    "Why does checkout reload twice?",
    "Translate the help pages",
    "Replace the date picker",
    "Add a size guide to every product",
    "Review the new signup form",
    "Test the site in Safari",
  ],
  "shop-api": [
    "Speed up search",
    "Upgrade the payment library",
    "Find the slow query on the orders page",
    "Add a limit to the coupon endpoint",
    "Explain how refunds work",
    "Send a receipt after every order",
    "Move the image jobs to a queue",
    "Log who changed a price",
    "Write tests for the tax rules",
    "Fix the timezone in reports",
  ],
  "mobile-app": [
    "Open links in the app",
    "Update the icon",
    "Fix the crash when the camera is off",
    "Shrink the download",
    "Let people sign in with a passkey",
    "Show orders without internet",
    "Why does the list jump while scrolling?",
    "Prepare the store screenshots",
  ],
  infra: [
    "Renew the certificates by themselves",
    "Cut the cost of the test runs",
    "Move the backups to another region",
    "Alert when the disk is almost full",
    "Clean up unused machines",
    "Document how to roll back",
  ],
  "data-reports": [
    "Weekly sales by country",
    "Which products are returned most?",
    "Compare this month with last year",
    "Clean the customer export",
    "Chart the visits per hour",
  ],
} as const;
const AGENTS = ["claude", "codex", "opencode"] as const;

/** What the scan answers, frame by frame. */
function scanFrames(): readonly SessionImportScanServerFrame[] {
  const now = Date.now();
  let count = 0;
  const groups = Object.entries(WORK).map(([folder, titles]) => ({
    location: {
      kind: "folder" as const,
      path: `/Users/sam/code/${folder}`,
      workspaceId: null,
    },
    gitBacked: true,
    sessions: titles.map((title) => {
      count += 1;
      return {
        harness: AGENTS[count % AGENTS.length],
        nativeSessionId: `session-${String(count)}`,
        title,
        firstPrompt: title,
        createdAt: now - count * 3 * HOUR,
        updatedAt: now - count * 3 * HOUR,
        messageCount: 8 + ((count * 7) % 40),
        hasSubagents: false,
        state: { kind: "importable" as const },
      };
    }),
  }));
  return [
    { kind: "started", providers: [...AGENTS], hasBinaryPayload: false },
    ...groups.map((group) => ({
      kind: "group" as const,
      group,
      hasBinaryPayload: false as const,
    })),
    {
      kind: "complete",
      totals: {
        groups: groups.length,
        sessions: count,
        importable: count,
        alreadyInTraycer: 0,
        unreadable: 0,
      },
      hasBinaryPayload: false,
    },
  ];
}

function scanSession(): IStreamSession {
  let closed = false;
  return {
    sendClientFrame: () => undefined,
    onServerFrame: (handler: ServerFrameHandler) => {
      scanFrames().forEach((frame, i) => {
        window.setTimeout(
          () => {
            if (!closed) handler(frame, null);
          },
          300 + i * 120,
        );
      });
    },
    onStatusChange: () => undefined,
    requestReconnect: () => undefined,
    hasSentOpenRequest: () => true,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 1 }),
    close: () => {
      closed = true;
    },
  };
}

const streamClient: IHostStreamClient<HostStreamRpcRegistry> = {
  subscribe: scanSession,
  subscribeWithParamsProvider: scanSession,
  close: () => undefined,
  isClosed: () => false,
  isReady: () => true,
  notifyBearerRotated: () => undefined,
  notifyCloudVerdictChanged: () => undefined,
  reconnectAll: () => undefined,
  getMethodSupport: () => "supported",
  subscribeMethodSupport: () => () => undefined,
  getMethodSchemaVersion: () => null,
  subscribeAvailabilityRecovered: () => () => undefined,
  getClosedReason: () => null,
  onClosed: () => () => undefined,
  instanceId: HOST_ID,
};
const STREAM: StreamRuntimeBinding = {
  wsStreamClient: streamClient,
  hostId: HOST_ID,
  retain: null,
};

/** Imports what was picked, one session after the other. */
setSessionImportStartHandle({
  attach: () => undefined,
  start: ({ selections, titles }, { hostId }) => {
    const runs = useSessionImportRunStore.getState();
    const runId = "run-1";
    const total = selections.length;
    runs.markStarting(hostId, titles);
    runs.applyStarted(hostId, { runId, total, attached: false });
    selections.forEach((selection, i) => {
      window.setTimeout(() => {
        const outcome = {
          kind: "imported" as const,
          epicId: `task-${String(i)}`,
          chatId: `chat-${String(i)}`,
        };
        runs.applyProgress(
          hostId,
          progressEntryFrom({ runId, ...selection, outcome }),
        );
        if (i < total - 1) return;
        runs.applyComplete(hostId, {
          runId,
          counts: { imported: total, skippedAlreadyImported: 0, failed: 0 },
        });
      }, i * 60);
    });
  },
});

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "2.0.0",
    pid: 1,
    systemHostName: "sams-macbook.local",
    displayName: "Sam's MacBook",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const queryClient = createPageQueryClient();

let requests = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `${HOST_ID}-${String(++requests)}`,
    handlers: {
      ...settingsHostHandlers,
      "providers.list": () => ({
        providers: ORDERED_PROVIDERS.map(({ providerId }) => agent(providerId)),
        native: null,
      }),
      "providers.setEnabled": ({ providerId, enabled }) => {
        if (enabled) turnedOn.add(providerId);
        else turnedOn.delete(providerId);
        return { state: agent(providerId) };
      },
      "sessionImport.status": () => ({ active: null, lastCompleted: null }),
    },
  });

/** Shows its children once the computer has someone to answer. */
function SignedIn(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (ready || binding === null) return;
    const { hostClient } = binding;
    const unsubscribe = hostClient.onChange(() => setReady(true));
    hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

export function FirstRunComputer(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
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
          <LazyMotion features={domAnimation}>
            <TooltipProvider>
              <StreamRuntimeContext.Provider value={STREAM}>
                <SignedIn>{props.children}</SignedIn>
              </StreamRuntimeContext.Provider>
            </TooltipProvider>
          </LazyMotion>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}
