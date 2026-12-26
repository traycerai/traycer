import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  ConnectorAttemptRecord,
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_NO_TEAMS,
} from "@traycer/protocol/environment/connector-installs";
import type { ExternalMessageNote } from "@traycer/protocol/persistence/epic/outside-conversation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { ConnectionNote } from "@/components/chat/connection-note";
import { NewestConnectionNotesContext } from "@/components/chat/newest-connection-notes";
import { ConnectorProposalLive } from "@/components/chat/segments/connector-proposal-live";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import type { ProposalEnvironmentResolver } from "@/components/chat/segments/connector-proposal-policy";
import {
  ProposalEditContext,
  ProposalDismissConnectContext,
  ProposalWriteContext,
} from "@/components/chat/segments/trigger-proposal-context";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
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

// One function for every scene: a new one would build the sign-in again.
const NO_REMOTE_HOSTS: RemoteHostFetcher = () =>
  Promise.resolve({ kind: "hosts", entries: [] });

type ProposalScene =
  | "chat-1"
  | "chat-reading"
  | "chat-reading-ended"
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
  | "linear-chat-admin"
  | "linear-chat-admin-reading"
  | "linear-chat-no-teams"
  | "linear-chat-no-teams-reading"
  | "github-chat-1"
  | "github-chat-waiting"
  | EndedScene;

type EndedScene =
  | "ended-chat"
  | "ended-member"
  | "ended-back"
  | "ended-older"
  | "chat-disconnected"
  | "webhook-off-chat"
  | "webhook-gone-chat"
  | "webhook-member"
  | "webhook-refused"
  | "webhook-back"
  | "other-account-chat";

interface ProposalCardProbe {
  readonly ready: boolean;
  readonly show: (scene: ProposalScene) => Promise<void>;
  readonly answer: (operation: string, answer: AttemptAnswer) => void;
  /** Answers the list a "chat-reading" scene waits for. */
  readonly release: () => void;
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

type EndedNote = Extract<
  ExternalMessageNote,
  { readonly kind: "events_ended" | "account_changed" }
>;

interface SceneState {
  readonly catalogueId: string;
  /** What the bot was told of the connection, in place of a proposal. */
  readonly note: EndedNote | null;
  /** Whether a later note about the same connection stands below this one. */
  readonly newest: boolean;
  readonly role: "editor" | "viewer";
  readonly revision: number;
}

/** The read that says whether there is something to connect. */
const LIST_READ = "GET connector-services";

function catalogueOf(scene: ProposalScene): string {
  if (scene.startsWith("linear-")) return "linear";
  if (scene.startsWith("github-")) return "github";
  return "sentry";
}

/** What the bot was told, at 09:14 today. */
function noteOf(scene: ProposalScene): EndedNote | null {
  const ended = (
    reason: Extract<EndedNote, { readonly kind: "events_ended" }>["reason"],
  ): EndedNote => ({
    kind: "events_ended",
    reason,
    at: new Date().setHours(9, 14, 0, 0),
  });
  switch (scene) {
    case "ended-chat":
    case "ended-member":
    case "ended-back":
    case "ended-older":
      return ended("access_ended");
    case "chat-disconnected":
      return ended("disconnected");
    case "webhook-off-chat":
    case "webhook-member":
    case "webhook-back":
      return ended("webhook_off");
    case "webhook-gone-chat":
    case "webhook-refused":
      return ended("webhook_deleted");
    case "other-account-chat":
      return { kind: "account_changed", from: "acme", to: "globex" };
    default:
      return null;
  }
}

/** Where PagerDuty stands in a scene with a note, and who reads it. */
function endedWorld(
  world: ConnectorListWorld,
  scene: ProposalScene,
): "editor" | "viewer" {
  switch (scene) {
    case "ended-chat":
    case "ended-older":
      world.loseAccess("pagerduty", "acme", 1);
      return "editor";
    case "ended-member":
      world.loseAccess("pagerduty", "acme", 1);
      world.connectedBy = "Dana Reed";
      return "viewer";
    case "ended-back":
      world.connect("pagerduty", "acme", 1);
      world.connectedBy = "Sam Rivera";
      return "editor";
    case "webhook-off-chat":
      world.connect("pagerduty", "acme", 1);
      world.change("pagerduty", { reason: "webhook_off" });
      return "editor";
    case "webhook-gone-chat":
    case "webhook-refused":
      world.connect("pagerduty", "acme", 1);
      world.change("pagerduty", { reason: "webhook_deleted" });
      return "editor";
    case "webhook-member":
      world.connect("pagerduty", "acme", 1);
      world.change("pagerduty", { reason: "webhook_off" });
      world.connectedBy = "Dana Reed";
      return "viewer";
    case "webhook-back":
      world.connect("pagerduty", "acme", 1);
      return "editor";
    default:
      return "editor";
  }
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
    case "chat-reading-ended":
      world.endSentryApproval("Acme", 0);
      world.hold(LIST_READ);
      break;
    case "chat-2":
      world.connect("sentry", "Acme", 1);
      break;
    case "linear-chat-admin":
    case "linear-chat-admin-reading":
      world.change("linear", {
        events: "awaiting_approval",
        reason: LINEAR_ADMIN_NEEDED,
        account: "Acme",
      });
      break;
    case "linear-chat-no-teams":
    case "linear-chat-no-teams-reading":
      world.connect("linear", "Acme", 1);
      world.change("linear", { reason: LINEAR_NO_TEAMS });
      break;
    case "chat-code":
      world.answer("preview", {
        kind: "result",
        result: { kind: "preview", workspaceLabel: "Acme" },
      });
      break;
    default:
      role = endedWorld(world, scene);
  }
  if (scene.endsWith("-reading")) world.hold(LIST_READ);
  return { world, role };
}

const query = new URLSearchParams(window.location.search);
const initialScene = (query.get("scene") ?? "chat-1") as ProposalScene;
let active = buildWorld(initialScene);
let shownScene = initialScene;
/** A bot's chat as a conversation, or in its Detailed view. */
const conversation = query.get("view") !== "detailed";

const base = new ConnectorPageRunner({
  // A stored note's card asks the chat's computer which environment it is in.
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/connector-proposal-card",
    version: "2.0.0",
    pid: 1,
    systemHostName: "fixture.local",
    displayName: "Sam's Mac",
    availability: "available",
  },
  environments: [],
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
    if (
      shownScene === "webhook-refused" &&
      pathname.endsWith("/pagerduty/webhook/switch-on")
    )
      return {
        status: 403,
        text: JSON.stringify({
          code: "connector_provider_refused",
          reason: "webhook_limit",
        }),
      };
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
  "environment.status": { major: 1, minor: 4 },
});
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => "fixture-request",
    handlers: {
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "team", teamName: TEAM_LABEL },
        }),
    },
  });

const queryClient = createPageQueryClient();
const signedIn = base.signInFixture();
useAuthStore.setState({
  shareableTeams: [{ teamId: "team-1", slug: "acme", avatarUrl: null }],
});

/** The bot's row for a note, as its chat draws it. */
function EndedNoteRow(props: {
  readonly messageId: string;
  readonly note: EndedNote;
  readonly newest: boolean;
}): ReactNode {
  const { messageId, note, newest } = props;
  return (
    <ChatTranscriptProvider
      value={{ chatId: SESSION.address, hostId: HOST_ID, payerHostId: null }}
    >
      <CourierSkinContext value={conversation}>
        <NewestConnectionNotesContext
          value={new Set(newest ? [messageId] : [])}
        >
          <ConnectionNote
            key={messageId}
            messageId={messageId}
            external={{
              sender: {
                provider: "pagerduty",
                displayName:
                  note.kind === "events_ended" && note.reason === "disconnected"
                    ? "Dana Reed"
                    : null,
              },
              replyable: false,
              late: false,
              note,
            }}
            note={note}
          />
        </NewestConnectionNotesContext>
      </CourierSkinContext>
    </ChatTranscriptProvider>
  );
}

export function ConnectorProposalFixture(): ReactNode {
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<SceneState>({
    catalogueId: catalogueOf(initialScene),
    note: noteOf(initialScene),
    newest: initialScene !== "ended-older",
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
        shownScene = scene;
        opened.length = 0;
        setState((current) => ({
          catalogueId: catalogueOf(scene),
          note: noteOf(scene),
          newest: scene !== "ended-older",
          role: active.role,
          revision: current.revision + 1,
        }));
        await queryClient.invalidateQueries();
      },
      answer: (operation, answer) => active.world.answer(operation, answer),
      release: () => active.world.release(),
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
          remoteFetcher={NO_REMOTE_HOSTS}
          fallback={null}
        >
          <TooltipProvider>
            <ProposalWriteContext value>
              <ProposalDismissConnectContext value={state.role !== "viewer"}>
                <ProposalEditContext value={state.role !== "viewer"}>
                  <ChatTileSessionContext value={SESSION}>
                    <UnifiedConnectorConnectMount />
                    <main className="min-h-screen bg-background px-3.5 py-5 text-foreground sm:px-14 sm:py-6">
                      <div
                        data-testid="proposal-column"
                        className="mx-auto flex w-full max-w-3xl flex-col gap-3"
                      >
                        {state.note === null ? (
                          <ConnectorProposalLive
                            key={`${state.catalogueId}-${String(state.revision)}`}
                            blockId={`proposal-${String(state.revision)}`}
                            catalogueId={state.catalogueId}
                            dismissed={false}
                            place={undefined}
                            environmentResolver={RESOLVER}
                            connect={undefined}
                            dismiss={() => undefined}
                          />
                        ) : (
                          <EndedNoteRow
                            messageId={`note-${String(state.revision)}`}
                            note={state.note}
                            newest={state.newest}
                          />
                        )}
                      </div>
                    </main>
                  </ChatTileSessionContext>
                </ProposalEditContext>
              </ProposalDismissConnectContext>
            </ProposalWriteContext>
          </TooltipProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<ConnectorProposalFixture />);
