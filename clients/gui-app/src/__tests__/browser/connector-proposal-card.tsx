import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  ConnectorAttemptRecord,
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { ConnectorProposalLive } from "@/components/chat/segments/connector-proposal-live";
import type { EndedConnection } from "@/components/chat/segments/connector-ended";
import type { ProposalEnvironmentResolver } from "@/components/chat/segments/connector-proposal-policy";
import { ProposalEditContext } from "@/components/chat/segments/trigger-proposal-context";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import "@/lib/theme-applier";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import "@/index.css";
import { jsonEnvironmentAnswer } from "../../../__tests__/create-fake-runner-host";
import {
  ConnectorListWorld,
  ENVIRONMENT_ID,
  HOST_ID,
  type AttemptAnswer,
} from "./connector-list-world";
import { ConnectorPageRunner } from "./connector-page-runner";
import { createPageQueryClient } from "./page-query-client";

type ProposalScene =
  | "chat-1"
  | "chat-waiting"
  | "chat-trouble"
  | "chat-code"
  | "chat-role"
  | "chat-role-ended"
  | "approved"
  | "chat-viewer"
  | "chat-2"
  | "phone-chat"
  | "linear-chat-1"
  | "linear-chat-waiting"
  | "github-chat-1"
  | "github-chat-waiting"
  | "ended-chat"
  | "ended-member"
  | "ended-back";

interface ProposalCardProbe {
  readonly ready: boolean;
  readonly show: (scene: ProposalScene) => Promise<void>;
  readonly answer: (operation: string, answer: AttemptAnswer) => void;
  readonly opened: () => readonly string[];
}

declare global {
  interface Window {
    __connectorProposalCard?: ProposalCardProbe;
  }
}

const HOUR = 3_600_000;
const TEAM_LABEL = "Acme Team";
const SESSION = {
  epicId: "epic-a",
  address: "chat-a",
  hostId: HOST_ID,
} as const;
const RESOLVER: ProposalEnvironmentResolver = {
  resolve: () =>
    Promise.resolve({ kind: "environment", environmentId: ENVIRONMENT_ID }),
};

interface SceneState {
  readonly catalogueId: string;
  readonly ended: EndedConnection | undefined;
  readonly role: "editor" | "viewer";
  readonly revision: number;
}

function catalogueOf(scene: ProposalScene): string {
  if (scene.startsWith("linear-")) return "linear";
  if (scene.startsWith("github-")) return "github";
  if (scene.startsWith("ended-")) return "pagerduty";
  return "sentry";
}

/** PagerDuty ended its access at 09:14 today. */
function endedOf(scene: ProposalScene): EndedConnection | undefined {
  return scene.startsWith("ended-")
    ? {
        reason: "access_ended",
        at: new Date().setHours(9, 14, 0, 0),
        byName: null,
      }
    : undefined;
}

function buildWorld(scene: ProposalScene): {
  readonly world: ConnectorListWorld;
  readonly role: "editor" | "viewer";
} {
  const world = new ConnectorListWorld();
  let role: "editor" | "viewer" = "editor";
  switch (scene) {
    case "chat-role":
      world.askSentryAdmin("sentry_admin_requested", "Acme", {
        yours: true,
        endsInMs: 24 * HOUR,
      });
      break;
    case "chat-role-ended":
      world.askSentryAdmin("sentry_admin_link_ended", "Acme", {
        yours: true,
        endsInMs: -HOUR,
      });
      break;
    case "approved":
      world.askSentryAdmin("sentry_admin_approved", "Acme", {
        yours: true,
        endsInMs: 0,
      });
      break;
    case "chat-viewer":
      role = "viewer";
      break;
    case "ended-chat":
      world.loseAccess("pagerduty", "acme", 1);
      break;
    case "ended-member":
      world.loseAccess("pagerduty", "acme", 1);
      world.connectedBy = "Dana Reed";
      role = "viewer";
      break;
    case "ended-back":
      world.connect("pagerduty", "acme", 1);
      world.connectedBy = "Sam Rivera";
      break;
    case "chat-2":
      world.connect("sentry", "Acme", 1);
      break;
    case "chat-code":
      world.answer("preview", {
        kind: "result",
        result: { kind: "preview", workspaceLabel: "Acme" },
      });
      break;
    default:
      break;
  }
  return { world, role };
}

const query = new URLSearchParams(window.location.search);
const initialScene = (query.get("scene") ?? "chat-1") as ProposalScene;
let active = buildWorld(initialScene);

const base = new ConnectorPageRunner({
  localHost: null,
  onRequest: (request) => {
    const { pathname } = new URL(request.url);
    if (
      request.method === "GET" &&
      pathname === "/api/v3/environments/me/settings-summary"
    ) {
      return jsonEnvironmentAnswer({
        version: 1,
        summaries: [
          {
            environmentId: ENVIRONMENT_ID,
            hostCount: 1,
            effectiveRole: active.role,
            memberCount: 3,
          },
        ],
      });
    }
    return active.world.respond(request);
  },
  answerBots: (request) => Promise.resolve(active.world.respondToBots(request)),
});

const saved = new Map<string, ConnectorAttemptRecord>();
const store: ConnectorReturnStore = {
  save: (_scope, record) => {
    saved.set(record.attemptId, record);
    return Promise.resolve();
  },
  remove: (_scope, attemptId) => {
    saved.delete(attemptId);
    return Promise.resolve();
  },
  restore: () => Promise.resolve([...saved.values()]),
};
const opened: string[] = [];
const deliveries = new Set<(delivery: ConnectorReturnDelivery) => void>();

const FIXTURE_AT = new Date("2024-01-01T00:00:00Z");
const FIXTURE_USER = createAuthenticatedUserFixture({
  teamSubscriptions: [
    {
      id: "sub-team-1",
      userID: null,
      orgID: "team-1",
      teamID: "team-1",
      customerId: "cus-team-1",
      createdAt: FIXTURE_AT,
      updatedAt: FIXTURE_AT,
      subscriptionExpiry: null,
      trialEndsAt: null,
      subscriptionStatus: "PRO",
      hasPaymentMethod: true,
      isInTrial: false,
      rechargeRateSeconds: 3600,
      totalPlanCredits: 0,
      hasActiveBundle: false,
      bundleSummary: {
        bundleTotal: 0,
        bundleConsumed: 0,
        bundleRemaining: 0,
      },
      team: {
        id: "team-1",
        slug: "acme",
        avatarUrl: null,
        privacyMode: false,
        createdAt: FIXTURE_AT,
        updatedAt: FIXTURE_AT,
      },
    },
  ],
});

const runner: IRunnerHost = new Proxy<IRunnerHost>(base, {
  get(target, property) {
    switch (property) {
      case "validateAuthTokenIdentity":
        return () =>
          Promise.resolve({ kind: "valid" as const, user: FIXTURE_USER });
      case "listEnvironments":
        return () =>
          Promise.resolve({
            kind: "ok" as const,
            list: {
              environments: [
                {
                  environmentId: ENVIRONMENT_ID,
                  ownerKind: "organization" as const,
                  ownerId: "team-1",
                  roomId: "room-a",
                  label: TEAM_LABEL,
                },
              ],
            },
          });
      case "connectorReturnStore":
        return store;
      case "connectorReturnScheme":
        return "traycer-dev";
      case "onConnectorReturn":
        return (handler: (delivery: ConnectorReturnDelivery) => void) => {
          deliveries.add(handler);
          return { dispose: () => void deliveries.delete(handler) };
        };
      case "openExternalLink":
        return (url: string): Promise<void> => {
          opened.push(url);
          return Promise.resolve();
        };
      default: {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function"
          ? (...given: readonly unknown[]): unknown =>
              Reflect.apply(value, target, given)
          : value;
      }
    }
  },
});

recordNegotiatedHostManifest(HOST_ID, {
  "chat.connectorProposal": { major: 1, minor: 0 },
});
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => "fixture-request",
    handlers: {},
  });

const queryClient = createPageQueryClient();
const signedIn = base.signInFixture();
useAuthStore.setState({
  shareableTeams: [{ teamId: "team-1", slug: "acme", avatarUrl: null }],
});

export function ConnectorProposalFixture(): ReactNode {
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<SceneState>({
    catalogueId: catalogueOf(initialScene),
    ended: endedOf(initialScene),
    role: active.role,
    revision: 0,
  });

  useEffect(() => {
    let mounted = true;
    void signedIn.then(() => {
      if (mounted) setReady(true);
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!ready) return undefined;
    window.__connectorProposalCard = {
      ready: true,
      show: async (scene) => {
        active = buildWorld(scene);
        opened.length = 0;
        setState((current) => ({
          catalogueId: catalogueOf(scene),
          ended: endedOf(scene),
          role: active.role,
          revision: current.revision + 1,
        }));
        await queryClient.invalidateQueries();
      },
      answer: (operation, answer) => active.world.answer(operation, answer),
      opened: () => [...opened],
    };
    return () => {
      window.__connectorProposalCard = undefined;
    };
  }, [ready]);

  if (!ready) return null;
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runner}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <TooltipProvider>
            <ProposalEditContext value>
              <ChatTileSessionContext value={SESSION}>
                <UnifiedConnectorConnectMount />
                <main className="min-h-screen bg-background px-3.5 py-5 text-foreground sm:px-14 sm:py-6">
                  <div
                    data-testid="proposal-column"
                    className="mx-auto flex w-full max-w-3xl flex-col gap-3"
                  >
                    <ConnectorProposalLive
                      key={`${state.catalogueId}-${String(state.revision)}`}
                      blockId={`proposal-${String(state.revision)}`}
                      catalogueId={state.catalogueId}
                      ended={state.ended}
                      dismissed={false}
                      environmentResolver={RESOLVER}
                      connect={undefined}
                      dismiss={() => undefined}
                    />
                  </div>
                </main>
              </ChatTileSessionContext>
            </ProposalEditContext>
          </TooltipProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<ConnectorProposalFixture />);
