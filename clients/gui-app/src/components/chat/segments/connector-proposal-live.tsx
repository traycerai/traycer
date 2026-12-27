import { AskConnectorAgain } from "./ask-again";
import { useWindowHostOwnership } from "@/hooks/environment/use-window-host-is-team-computer";
import {
  configurationRoleOf,
  mayChangeConfiguration,
  personalReadOnlyOnTeamComputer,
} from "@/components/settings/environment/configuration-source";
import {
  githubChoiceMatches,
  connectsJiraTools,
  type GithubChoice,
} from "@/components/settings/environment/connector-selection";
import {
  TriggerProposalContext,
  useCanDismissConnect,
  useCanEditProposals,
  useCanWriteBesideProposals,
} from "./trigger-proposal-context";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { chatRow } from "@/components/task-bots/chat-rows";
import { taskChatRowOf } from "@/components/task-bots/task-panel/task-bots-model";
import { startedByViewer } from "@/components/task-bots/task-panel/task-thread-state";
import { useGitlabForBot } from "@/hooks/bot-connectors/use-bot-gitlab";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  canCancelReturn,
  dismissFailedReturn,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import {
  CONNECT_FAILED,
  connectRefusalLine,
  isAccessDenial,
} from "@/components/settings/environment/connector-refusal";
import { connectorWebhookStopped } from "@/components/settings/environment/connector-approval";
import { ConnectorLine } from "@/components/settings/environment/connector-list-row";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import {
  ConnectorReturnCancel,
  ConnectorReturnControls,
} from "@/components/settings/environment/connector-return-controls";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  EnvironmentConnectorSummary,
  EnvironmentConnectorsResponse,
  GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type {
  ChatConnectorProposalRequest,
  ChatConnectorProposalResponse,
} from "@traycer/protocol/host/chat/connector-proposal";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useChatTileSession,
  type ChatTileSessionValue,
} from "@/components/chat/chat-tile-session-context";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useHostOwnEnvironment,
  type HostPlacement,
} from "@/hooks/environment/use-host-own-environment";
import {
  RetiredConnectorServicesRead,
  connectorServicesScopeKey,
  retireConnectorServicesRead,
  useConnectorServices,
  useRenderedConnectorServicesRead,
  type ConnectorServicesFencedRead,
  type ConnectorServicesRenderedContinuation,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import { useOnScreenWhile } from "@/hooks/ui/use-on-screen";
import { isWindowAttended } from "@/hooks/ui/use-window-attended";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useAppReturn } from "@/hooks/use-app-return";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useConnectorServicesWatch } from "@/hooks/environment/use-connector-services-watch";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  connectorProposalQueryKeys,
  environmentQueryKeys,
} from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { proposedRepositoryTitle } from "./proposal-card-text";
import type { RenderProposalRequest } from "./request-shell";
import { ConnectorProposalApproval } from "./connector-proposal-approval";
import type { Offer } from "./answer-offer";
import {
  connectedAgainDetail,
  endedByWebhook,
  type EndedConnection,
} from "./connector-ended";
import { ConnectorEndedCard } from "./connector-ended-card";
import { ConnectorWebhookCard } from "./connector-webhook-card";
import {
  ConnectorProposalCard,
  DismissedConnectorProposal,
} from "./connector-proposal-card";
import { ConnectorProposalLinear } from "./connector-proposal-linear";
import {
  ConnectorProposalFailure,
  ConnectorProposalTeammate,
} from "./connector-proposal-ask";
import { ConnectorProposalViewer } from "./connector-proposal-viewer";
import { failsAsInList, failureHasActions } from "./connector-proposal-words";
import { useConnectedBy } from "./use-connected-by";
import { useServicesSinceEnded } from "./use-services-since-ended";
import {
  AddedRepositoryCard,
  AskedRepositoryCard,
  type ProposedRepository,
  type TellReached,
} from "./github-repository-proposal";
import {
  useUnifiedConnectorConnect,
  type ConnectorForBot,
  type UnifiedConnectorConnect,
} from "./connector-proposal-connect";
import {
  connectedGithubAccount,
  connectorCatalogueName,
  proposalCardView,
  type ProposalCardView,
  type ProposalEnvironmentAnswer,
  type ProposalEnvironmentRead,
  type ProposalEnvironmentResolver,
  type ProposalServicesRead,
} from "./connector-proposal-policy";
import { TelegramProposal } from "./telegram-proposal";
import {
  proposalDismissRequest,
  proposalSubjectOf,
  useProposalDismiss,
} from "./use-proposal-dismiss";

function environmentReadOf(
  enabled: boolean,
  query: {
    readonly isError: boolean;
    readonly isPending: boolean;
    readonly data: ProposalEnvironmentAnswer | undefined;
  },
): ProposalEnvironmentRead {
  if (!enabled || query.isError) return { kind: "unavailable" };
  if (query.isPending || query.data === undefined) return { kind: "pending" };
  return query.data;
}

function proposalServicesOf(
  environmentId: string | null,
  services: ConnectorServicesResult,
): ProposalServicesRead {
  if (environmentId === null) return { kind: "idle" };
  if (!services.isViewAllowed() || services.accessRefused) {
    return { kind: "closed" };
  }
  // A read that fails takes the card away from nobody: it stands on the last
  // list, and only a sign-in under way waits for a good one.
  if (services.data !== undefined) {
    return {
      kind: "success",
      connectors: services.data.connectors,
      readAt: services.readAt,
    };
  }
  return { kind: services.isPending ? "pending" : "closed" };
}

function proposalPlacementRead(
  asked: boolean,
  placement: HostPlacement,
): ProposalEnvironmentRead {
  if (!asked || placement.failed || placement.local) {
    return asked ? { kind: "unavailable" } : { kind: "pending" };
  }
  if (!placement.resolved || placement.environmentId === null) {
    return placement.resolved ? { kind: "unavailable" } : { kind: "pending" };
  }
  return { kind: "environment", environmentId: placement.environmentId };
}

function useProposalEnvironmentRead(
  session: ChatTileSessionValue | null,
  dismissed: boolean,
  catalogueId: string,
  resolver: ProposalEnvironmentResolver | undefined,
): ProposalEnvironmentRead {
  const subject = proposalSubjectOf(session);
  const taskId = subject.taskId;
  const chatId = subject.chatId;
  const ownerUserId = subject.ownerUserId;
  const catalogueKnown = connectorCatalogueName(catalogueId) !== null;
  const enabled =
    resolver !== undefined && taskId.length > 0 && !dismissed && catalogueKnown;
  const query = useQuery(
    queryOptions({
      queryKey: [
        ...connectorProposalQueryKeys.environment({
          taskId,
          chatId,
          ownerUserId,
        }),
        resolver,
      ],
      enabled,
      retry: false,
      queryFn: (): Promise<ProposalEnvironmentAnswer> => {
        if (resolver === undefined || taskId.length === 0) {
          return Promise.resolve({ kind: "unavailable" });
        }
        return resolver.resolve({ taskId, chatId, ownerUserId });
      },
    }),
  );
  return environmentReadOf(enabled, query);
}

function useTranscriptPlacement(
  dismissed: boolean,
  catalogueId: string,
  live: boolean,
  hidden: boolean,
): Pick<HostPlacement, "failed" | "retry"> & {
  readonly read: ProposalEnvironmentRead;
} {
  const transcript = useMaybeChatTranscript();
  const binding = useHostBinding();
  const hostId = transcript === null ? null : transcript.hostId;
  const client = useMemo(
    () => (hostId === null ? null : resolveNamedHostClient(binding, hostId)),
    [binding, hostId],
  );
  const catalogueKnown = connectorCatalogueName(catalogueId) !== null;
  const asked =
    live && !dismissed && catalogueKnown && hostId !== null && client !== null;
  const placement = useHostOwnEnvironment(
    client,
    hostId,
    asked && (hidden ? "on-mount" : "at-once"),
  );
  return {
    read: proposalPlacementRead(asked, placement),
    failed: placement.failed,
    retry: placement.retry,
  };
}

/** Beside somebody else's request, a "Not now" that can't be sent is left out. */
function offersDismiss(
  reader: ProposalReader,
  mayDismiss: boolean,
  dismiss: ((request: ChatConnectorProposalRequest) => void) | undefined,
  hostCanAct: boolean,
): boolean {
  const canSend = dismiss !== undefined || hostCanAct;
  return mayDismiss && (reader === "answer" || canSend);
}

/** `hostCanAct`: the session's host is reachable and has the method. */
function proposalDismissDisabled(
  busy: boolean,
  session: ChatTileSessionValue | null,
  dismiss: ((request: ChatConnectorProposalRequest) => void) | undefined,
  hostCanAct: boolean,
): boolean {
  return busy || session === null || (dismiss === undefined && !hostCanAct);
}

function proposalConnectDisabled(
  busy: boolean,
  view: ProposalCardView,
): boolean {
  return busy || view.kind !== "connect" || !view.connectEnabled;
}

function connectorReadMissing(error: unknown): boolean {
  return (
    error instanceof EnvironmentCloudError && error.kind === "not_readable"
  );
}

/**
 * The committed proposal a press is bound to. A new object replaces it when
 * the placement, the proposal's block or catalogue id, its dismissal, or the
 * read-only verdict changes, which retires every press holding the old one.
 * The press's own busy state is not part of it.
 */
interface CommittedProposal {
  readonly hostId: string | null;
  readonly environmentId: string | null;
  readonly binding: object | null;
  readonly catalogueId: string;
  readonly eligible: boolean;
}

interface CapturedConnectPress {
  readonly githubConnected: (choice: GithubChoice) => void;
  readonly continuation: ConnectorServicesRenderedContinuation;
  /** The row this press was made on, from the render that drew it. */
  readonly row: EnvironmentConnectorSummary;
  /** It is connected already, and may not do all the proposal is for. */
  readonly again: boolean;
  readonly connect: UnifiedConnectorConnect;
  /** The press may still go on: its access holds and the proposal is unchanged. */
  readonly current: () => boolean;
  /** The card is still on screen for the same person and proposal. */
  readonly lifetime: () => boolean;
  readonly refused: (code: string, failed: ReturnView | null) => void;
  readonly forBot: ConnectorForBot | null;
}

/**
 * The press body lives outside the card: React Compiler cannot lower a `try`
 * with `finally`, or a `throw` inside a `try`, and would leave the whole card
 * uncompiled. `settle` clears the press's busy state on every exit.
 */
async function runConnectPress(
  captured: CapturedConnectPress,
  settle: () => void,
): Promise<void> {
  const { row } = captured;
  try {
    await Promise.resolve(
      captured.connect({
        environmentId: captured.continuation.environmentId,
        catalogueId: row.catalogueId,
        current: captured.current,
        lifetime: captured.lifetime,
        captured: captured.continuation,
        row,
        again: captured.again,
        refused: captured.refused,
        forBot: captured.forBot,
        ...("github" in row
          ? { githubConnected: captured.githubConnected }
          : {}),
      }),
    );
  } catch (error) {
    if (connectorReadMissing(error)) {
      await retireConnectorServicesRead(captured.continuation);
    }
    throw error;
  } finally {
    settle();
  }
}

function proposalService(
  data: EnvironmentConnectorsResponse | undefined,
  catalogueId: string,
): EnvironmentConnectorSummary | undefined {
  return data?.connectors.find((row) => row.catalogueId === catalogueId);
}

/** The connection whose card may say who made it. */
function namedConnection(
  service: EnvironmentConnectorSummary | undefined,
  environmentId: string | null,
  connected: boolean,
  access: ProposalWait["access"],
) {
  const installKey = service?.actionSnapshot.install?.installKey;
  return connected &&
    access !== "read-only" &&
    service?.catalogueId === "pagerduty" &&
    environmentId !== null &&
    installKey !== undefined
    ? { environmentId, installKey }
    : null;
}

function proposalWorkspace(
  service: EnvironmentConnectorSummary | undefined,
  github: GithubChoice | null,
) {
  if (service && "github" in service) {
    if (!github || !githubChoiceMatches(service, github)) return null;
    return service.github.accounts.find(
      (account) => account.linkId === github.linkId,
    )?.accountLogin;
  }
  return service?.events?.installs.find(
    (install) =>
      install.id === service.actionSnapshot.install?.installKey &&
      install.status === "connected",
  )?.vendorAccountLabel;
}

function proposalPlacement(input: {
  readonly livePlacement: boolean;
  readonly placed: ProposalEnvironmentRead;
  readonly injected: ProposalEnvironmentRead;
  readonly authorized: boolean;
}) {
  const environment = input.livePlacement ? input.placed : input.injected;
  const environmentId =
    environment.kind === "environment" ? environment.environmentId : null;
  return {
    environment,
    environmentId,
    // The card waits for this list, so one shown again asks for it at once.
    listRead:
      input.authorized && environmentId !== null ? ("at-once" as const) : false,
  };
}

/**
 * `answer`: the bot's request is this person's to answer. `write`: they may
 * write in the chat, whose request is somebody else's. `read`: neither.
 */
type ProposalReader = "answer" | "write" | "read";

function useProposalReader(
  session: ChatTileSessionValue | null,
): ProposalReader {
  const answers = useCanEditProposals();
  const writes = useCanWriteBesideProposals();
  if (session === null) return "read";
  if (answers) return "answer";
  return writes ? "write" : "read";
}

/** Somebody else's card says nothing until this person's rights are known. */
function namesOnly(reader: ProposalReader, rightsKnown: boolean): boolean {
  return reader === "read" || (reader === "write" && !rightsKnown);
}

/**
 * `viewer`: the person may write in the chat, but not change the environment's
 * connectors. `read-only`: the card only names the service.
 */
type ProposalAccess = "full" | "viewer" | "read-only";

function proposalAccess(readOnly: boolean, mayChange: boolean): ProposalAccess {
  if (readOnly) return "read-only";
  return mayChange ? "full" : "viewer";
}

/** The card shows what the service waits for: its admin, or Linear's first team. */
function waitsOnService(view: ProposalCardView): boolean {
  return (
    view.kind === "linear" ||
    (view.kind === "connect" && view.approval !== null)
  );
}

/**
 * The environment as the list has it, undefined until that is read. A refresh
 * that fails takes the card away from no teammate: it stands on the last list, and
 * so does a card that waits for the service. Otherwise the owner's card says that
 * connecting is unavailable instead.
 */
function proposalEnvironment(
  environmentId: string | null,
  reader: ProposalReader,
  view: ProposalCardView,
  read: UseQueryResult<EnvironmentListResponseV11, HostRpcError>,
) {
  if (!read.isSuccess && reader !== "write" && !waitsOnService(view))
    return undefined;
  return read.data?.environments.find(
    (item) => item.environmentId === environmentId,
  );
}

function proposalDestination(input: {
  readonly environmentId: string | null;
  readonly environments: UseQueryResult<
    EnvironmentListResponseV11,
    HostRpcError
  >;
  readonly view: ProposalCardView;
  readonly reader: ProposalReader;
  readonly github: boolean;
  readonly restrictPersonal: boolean;
}) {
  const { environmentId, environments, view } = input;
  const descriptor = proposalEnvironment(
    environmentId,
    input.reader,
    view,
    environments,
  );
  const readOnly =
    namesOnly(input.reader, descriptor !== undefined) ||
    (input.github &&
      (!descriptor ||
        personalReadOnlyOnTeamComputer(
          descriptor.ownerKind === "user" ? "personal" : "team",
          input.restrictPersonal,
        )));
  const mayChange =
    descriptor === undefined ||
    mayChangeConfiguration(configurationRoleOf(descriptor));
  // The verdict needs the list, which is read again after a token refresh.
  const settled = input.reader === "read" || !environments.isLoading;
  const environmentLabel = descriptor?.label;
  const personal =
    descriptor === undefined ? null : descriptor.ownerKind === "user";
  const access = proposalAccess(readOnly, mayChange);
  const missingLabel =
    access === "full" &&
    (view.kind === "connect" || view.kind === "linear") &&
    !environmentLabel &&
    (environments.isError || environments.isSuccess);
  if (!missingLabel)
    return { access, settled, personal, environmentLabel, labelRefusal: null };
  return {
    access,
    settled,
    personal,
    environmentLabel,
    labelRefusal: environments.isError
      ? "connector_return_unavailable"
      : "environment_not_found",
  };
}

/** Linear with no team yet is connected all the same. */
function isConnected(view: ProposalCardView): boolean {
  return (
    view.kind === "connected" ||
    (view.kind === "linear" && view.need.kind === "teams")
  );
}

function proposalReturnPresentation(input: {
  readonly connection: ReturnView | null;
  readonly view: ProposalCardView;
  readonly services: ProposalServicesRead;
  /** The last read failed, so `services` may be an older list. */
  readonly readFailed: boolean;
  readonly access: ProposalAccess;
}) {
  const { connection, view, services, readFailed, access } = input;
  const active = connection !== null && connection.state.kind !== "failed";
  const connected = isConnected(view);
  const settled = !active && !connection?.github && connected;
  return {
    active,
    /** A sign-in under way brings its own news, but no list it can't read. */
    waitsForList: !active || readFailed,
    connected: settled,
    /** Its line is "Connected" alone. Linear's need brings a line of its own. */
    plainlyConnected:
      settled && (view.kind === "connected" || access === "read-only"),
    controls:
      (active || connection?.github || !connected) &&
      access === "full" &&
      !readFailed &&
      services.kind === "success"
        ? connection
        : null,
  };
}

interface ProposalReturn {
  readonly catalogueId: string;
  readonly environmentId: string | null;
  readonly controls: ReturnView | null;
  readonly connection: ReturnView | null;
  readonly line: string | null;
  readonly environmentLabel: string | undefined;
  readonly services: ConnectorServicesResult;
}

function proposalReturnControls(input: ProposalReturn): ReactNode {
  const { controls, connection, line, environmentLabel, services } = input;
  const { catalogueId, environmentId } = input;
  if (
    controls &&
    environmentId !== null &&
    failsAsInList(controls, catalogueId)
  )
    return (
      <ConnectorProposalFailure
        view={controls}
        catalogueId={catalogueId}
        environmentId={environmentId}
      />
    );
  if (controls) return <ConnectorReturnControls view={controls} />;
  const { error } = services;
  if (
    connection &&
    environmentLabel &&
    canCancelReturn(connection) &&
    services.isError &&
    !services.accessRefused &&
    services.isViewAllowed() &&
    error instanceof EnvironmentCloudError &&
    (error.kind === "unavailable" || error.kind === "no_response")
  ) {
    return (
      <ConnectorReturnCancel
        view={connection}
        label="Cancel"
        isViewAllowed={services.isViewAllowed}
      />
    );
  }
  if (!line) return null;
  return (
    <span role="alert" data-find-skip="">
      <ConnectorLine tone="failed">{line}</ConnectorLine>
    </span>
  );
}

interface ProposalWait {
  readonly catalogueId: string;
  readonly ended: EndedConnection | undefined;
  readonly access: ProposalAccess;
  readonly view: ProposalCardView;
  readonly active: boolean;
  /** The last attempt failed, and its own buttons say what comes next. */
  readonly refused: boolean;
  readonly environmentId: string | null;
  readonly environmentLabel: string | undefined;
  /** Null until the environment, and so the person's right in it, was read. */
  readonly personal: boolean | null;
}

/** Whom or what the card waits for in place of its own Connect. */
function proposalWaitsFor(
  input: ProposalWait,
): "admin" | "linear" | "teammate" | null {
  const { access, view, active } = input;
  if (active || access === "read-only") return null;
  if (view.kind === "linear")
    return input.personal !== null && input.environmentId !== null
      ? "linear"
      : null;
  if (view.kind !== "connect") return null;
  if (view.approval !== null && input.environmentId !== null) return "admin";
  return access === "viewer" && input.environmentLabel ? "teammate" : null;
}

/** The card waits, so its own Connect and "Not now" are away. */
function proposalWaiting(input: ProposalWait): boolean {
  return input.active || input.refused || proposalWaitsFor(input) !== null;
}

/**
 * Whether the card has a Connect: until its reads are in, it may. What Linear
 * waits for is shown once the person's right is read too.
 */
function connectOffer(
  view: ProposalCardView,
  environment: ProposalEnvironmentRead,
  services: ProposalServicesRead,
  rightRead: boolean,
): Offer {
  if (view.kind === "connect") return "ready";
  if (view.kind === "linear") return rightRead ? "gone" : "waiting";
  return environment.kind === "pending" || services.kind === "pending"
    ? "waiting"
    : "gone";
}

type ProposalStandingProps = ProposalWait &
  ProposalReturn & {
    readonly service: EnvironmentConnectorSummary | undefined;
    /** The read `service` is from. */
    readonly read: ConnectorServicesFencedRead | null;
    readonly connectDisabled: boolean;
    readonly onConnect: () => void;
  };

/** What stands under the card's title. */
function ProposalStanding(props: ProposalStandingProps): ReactNode {
  const { access, view, environmentId, environmentLabel, service, personal } =
    props;
  const waitsFor = proposalWaitsFor(props);
  const attempt = proposalReturnControls(props);
  if (
    waitsFor === "linear" &&
    view.kind === "linear" &&
    environmentId !== null &&
    personal !== null &&
    service !== undefined
  ) {
    return (
      <>
        {attempt}
        <ConnectorProposalLinear
          key={view.need.kind}
          need={view.need}
          service={service}
          environmentId={environmentId}
          personal={personal}
          mayChange={access === "full"}
          read={props.read}
        />
      </>
    );
  }
  if (view.kind !== "connect") return attempt;
  if (
    waitsFor === "admin" &&
    view.approval !== null &&
    environmentId !== null
  ) {
    return (
      <>
        {attempt}
        <ConnectorProposalApproval
          name={view.name}
          environmentId={environmentId}
          catalogueId={props.catalogueId}
          wait={view.approval}
          mayChange={access === "full" && personal !== null}
          connectDisabled={props.connectDisabled}
          onConnect={props.onConnect}
        />
      </>
    );
  }
  if (waitsFor === "teammate" && environmentLabel) {
    return environmentId !== null && props.catalogueId === "pagerduty" ? (
      <ConnectorProposalTeammate
        name={view.name}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        forNotes={view.forNotes}
        ended={props.ended ?? null}
      />
    ) : (
      <ConnectorProposalViewer
        name={view.name}
        environmentLabel={environmentLabel}
      />
    );
  }
  return attempt;
}

/** Whether somebody else can still change what the card shows. */
function isUndecided(
  view: ProposalCardView,
  environmentId: string | null,
  ended: EndedConnection | undefined,
  service: EnvironmentConnectorSummary | undefined,
): boolean {
  return (
    environmentId !== null &&
    (view.kind === "connect" ||
      view.kind === "linear" ||
      view.kind === "dismiss-only" ||
      (endedByWebhook(ended) && connectorWebhookStopped(service) !== null))
  );
}

/** A kept refusal gives way to Connected, which speaks for itself. */
function proposalRefusalLine(
  labelRefusal: string | null,
  refusal: string | null,
  connected: boolean,
): string | null {
  if (labelRefusal) return connectRefusalLine(labelRefusal);
  return connected ? null : refusal;
}

/**
 * The server refused the list to this person, or no longer shows them the
 * environment. A list another failure made unreadable is not that.
 */
function listDenied(error: unknown): boolean {
  return (
    error instanceof EnvironmentCloudError &&
    !(error instanceof RetiredConnectorServicesRead) &&
    (isAccessDenial(error.kind) || error.kind === "not_readable")
  );
}

function dismissedProposalTitle(
  catalogueId: string,
  repository: ProposedRepository | undefined,
): string | null {
  return repository === undefined
    ? connectorCatalogueName(catalogueId)
    : proposedRepositoryTitle(repository);
}

function shouldClearRefusal(
  refusal: string | null,
  active: boolean,
  error: unknown,
): boolean {
  return refusal !== null && (active || listDenied(error));
}

function showsRepositoryCard(
  repository: ProposedRepository | undefined,
  readOnly: boolean,
  view: ProposalCardView,
): repository is ProposedRepository {
  return repository !== undefined && (readOnly || view.kind !== "connect");
}

/**
 * Returning to the app can restore an unread placement or list. A repository
 * also needs fresh GitHub access, which someone else may have granted.
 */
function useProposalReread(input: {
  readonly repository: ProposedRepository | undefined;
  readonly view: ProposalCardView;
  readonly reader: ProposalReader;
  /** The person may not change the environment's connectors here. */
  readonly readOnly: boolean;
  readonly environmentId: string | null;
  readonly placement: Pick<HostPlacement, "failed" | "retry">;
  readonly environments: Pick<
    UseQueryResult<EnvironmentListResponseV11, HostRpcError>,
    "isError" | "refetch"
  >;
}): void {
  const { view, readOnly, environmentId, placement, environments } = input;
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const selected = useTabBodySelected();
  const shown = useOnScreenWhile(
    selected && input.reader === "answer" && view.kind !== "hidden",
  );
  const repository = showsRepositoryCard(input.repository, readOnly, view);
  const unread =
    placement.failed || (environmentId !== null && environments.isError);
  useAppReturn(
    shown && (unread || (repository && !readOnly)),
    async (event) => {
      if (event === "resume" && !isWindowAttended()) return;
      if (placement.failed) placement.retry();
      // Several open cards return together: one read serves them all.
      const joined = { cancelRefetch: false };
      if (environmentId === null) return;
      if (environments.isError) await environments.refetch(joined);
      if (!repository) return;
      await Promise.all(
        [
          connectorServicesScopeKey(environmentId, viewerId),
          environmentQueryKeys.githubAccounts(environmentId, viewerId),
        ].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }, joined),
        ),
      );
    },
  );
}

function renderRepositoryProposal(input: {
  readonly blockId: string;
  readonly repository: ProposedRepository;
  readonly renderRequest: RenderProposalRequest | undefined;
  readonly readOnly: boolean;
  readonly environmentId: string | null;
  readonly services: ProposalServicesRead;
  readonly renderedRead: ConnectorServicesRenderedContinuation | null;
  readonly waiting: boolean;
  readonly connectOffer: Offer;
  /** The connector list's first read is over, however it ended. */
  readonly listAnswered: boolean;
  readonly dismissDisabled: boolean;
  readonly onDismiss: () => void;
  readonly tellReached: TellReached | null;
}): ReactNode {
  const { repository } = input;
  // The first read may still make this the card that connects GitHub, whose
  // Connect lands where "Not now" stands here. A list that keeps failing is
  // read again and again, and must not hold the button each time.
  const undecided = input.connectOffer === "waiting" && !input.listAnswered;
  const row =
    input.services.kind === "success"
      ? input.services.connectors.find(
          (item): item is GithubConnectorSummary => "github" in item,
        )
      : undefined;
  return (
    <AskedRepositoryCard
      blockId={input.blockId}
      repository={repository}
      renderRequest={input.renderRequest}
      environmentId={input.environmentId}
      account={
        row === undefined ? null : connectedGithubAccount(row, repository.owner)
      }
      connection={{
        row,
        scope: input.renderedRead,
        waiting: input.waiting,
      }}
      dismiss={
        input.readOnly
          ? null
          : {
              disabled: input.dismissDisabled || undecided,
              onDismiss: input.onDismiss,
            }
      }
      tellReached={input.tellReached}
    />
  );
}

function proposalActions(input: {
  readonly reader: ProposalReader;
  readonly mayDismiss: boolean;
  readonly locked: boolean;
  readonly dismissPending: boolean;
  readonly connecting: boolean;
  readonly session: ChatTileSessionValue | null;
  readonly dismiss:
    | ((request: ChatConnectorProposalRequest) => void)
    | undefined;
  readonly hostCanAct: boolean;
  readonly hostCanAdd: boolean;
  readonly active: boolean;
  readonly environmentLabel: string | undefined;
  readonly view: ProposalCardView;
}) {
  const busy = input.locked || input.dismissPending || input.connecting;
  return {
    dismissDisabled:
      !input.mayDismiss ||
      proposalDismissDisabled(
        busy,
        input.session,
        input.dismiss,
        input.hostCanAct,
      ),
    // Not its own wait for the host: that would end the tries that follow.
    addDisabled:
      input.reader !== "answer" ||
      proposalDismissDisabled(
        input.locked,
        input.session,
        input.dismiss,
        input.hostCanAdd,
      ),
    connectDisabled: proposalConnectDisabled(
      busy || input.active || !input.environmentLabel,
      input.view,
    ),
  };
}

interface ProposalProps {
  readonly renderRequest?: RenderProposalRequest | undefined;
  readonly blockId: string;
  readonly catalogueId: string;
  readonly purpose?: ConnectorProposalStamp["purpose"];
  /** The card says that the service's events ended, and proposes nothing. */
  readonly ended?: EndedConnection | undefined;
  readonly dismissed: boolean;
  /** The proposal is to add this repository to its GitHub account. */
  readonly repository: ProposedRepository | undefined;
  readonly place: ConnectorProposalStamp["place"];
  readonly environmentResolver: ProposalEnvironmentResolver | undefined;
  readonly connect: UnifiedConnectorConnect | null | undefined;
  readonly dismiss:
    | ((request: ChatConnectorProposalRequest) => void)
    | undefined;
}

export function ConnectorProposalLive(props: ProposalProps) {
  const { repository } = props;
  if (repository?.state === "added" && !props.dismissed) {
    return (
      <AddedRepositoryCard
        blockId={props.blockId}
        repository={repository}
        renderRequest={props.renderRequest}
      />
    );
  }
  if (props.catalogueId === "telegram")
    return (
      <TelegramProposal
        blockId={props.blockId}
        dismissed={props.dismissed}
        place={props.place}
        renderRequest={props.renderRequest}
      />
    );
  return props.catalogueId === "github" ? (
    <GithubProposal {...props} />
  ) : (
    <LiveCard {...props} restrictPersonal={false} />
  );
}

function GithubProposal(props: ProposalProps) {
  const ownership = useWindowHostOwnership();
  return <LiveCard {...props} restrictPersonal={ownership !== "not-team"} />;
}

/** Whether the host is done with the card, so that asking again changes nothing. */
function proposalSettled(response: ChatConnectorProposalResponse): boolean {
  return (
    response.kind === "proposal" || response.code !== "session-unavailable"
  );
}

/** What a press or an answer of GitHub's does to the card on its host. */
function useProposalAction(
  session: ChatTileSessionValue | null,
  blockId: string,
) {
  const { dismissMutation, hostCanDismiss } = useProposalDismiss(
    session,
    blockId,
  );
  // `added` needs 1.1.
  const actionVersion = useHostMethodSchemaVersion(
    session === null ? null : session.hostId,
    "chat.connectorProposal",
  );

  /** Resolves to whether the host is done with the card. */
  const act = async (
    action: ChatConnectorProposalRequest["action"],
    disabled: boolean,
    override: ((request: ChatConnectorProposalRequest) => void) | undefined,
  ): Promise<boolean> => {
    if (disabled || session === null) return false;
    const request: ChatConnectorProposalRequest = {
      ...proposalDismissRequest(session, blockId),
      action,
    };
    if (override !== undefined) {
      override(request);
      return true;
    }
    return dismissMutation
      .mutateAsync(request)
      .then(proposalSettled, () => false);
  };

  return {
    act,
    dismissPending: dismissMutation.isPending,
    hostCanAct: hostCanDismiss,
    hostCanAdd:
      hostCanDismiss &&
      actionVersion !== null &&
      (actionVersion.major > 1 || actionVersion.minor >= 1),
  };
}

function useProposalVerdict(locked: boolean, settled: boolean): boolean {
  // A list that is only loading keeps the verdict a press was made under.
  const [verdict, setVerdict] = useState(locked);
  if (settled && verdict !== locked) setVerdict(locked);
  return verdict;
}

/**
 * The chat's bot goes on GitLab once the card's Connect ends. The server lets
 * only the person whose bot it is add it, so anybody else's Connect leaves
 * that to them.
 */
function useCardForBot(
  catalogueId: string,
  reader: ProposalReader,
): ConnectorForBot | null {
  const bot = useContext(TriggerProposalContext)?.bot ?? null;
  const somebodyElses = useStartedBySomebodyElse(bot);
  return useGitlabForBot(
    catalogueId === "gitlab" && reader === "answer" && !somebodyElses
      ? bot
      : null,
  );
}

/**
 * On the team's own computer every member answers a team bot's cards, so whose
 * bot it is takes the chat's record. One that names nobody leaves it to the
 * server.
 */
function useStartedBySomebodyElse(bot: ConnectorBotKey | null): boolean {
  const viewerId = useAuthStore((state) => state.profile?.userId ?? null);
  return useMaybeEpicStore((state) => {
    if (bot === null || !bot.botOwnerKey.startsWith("env_")) return false;
    const chat = chatRow(state.chats.byId, bot.botChatId);
    return (
      chat !== null &&
      !startedByViewer(taskChatRowOf(chat, state.chatRecordStarters), viewerId)
    );
  }, false);
}

function useLiveProposalView(
  props: ProposalProps,
  session: ChatTileSessionValue | null,
  connectReady: boolean,
) {
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const livePlacement = props.environmentResolver === undefined;

  // Placement is read before the services answer can hide this card.
  const [hidden, setHidden] = useState(false);
  const placement = useTranscriptPlacement(
    props.dismissed,
    props.catalogueId,
    livePlacement,
    hidden,
  );
  const injected = useProposalEnvironmentRead(
    session,
    props.dismissed,
    props.catalogueId,
    props.environmentResolver,
  );
  const { environment, environmentId, listRead } = proposalPlacement({
    livePlacement,
    placed: placement.read,
    injected,
    authorized,
  });

  const connectorServices = useConnectorServices(environmentId);
  const services = useServicesSinceEnded(
    props.ended,
    proposalServicesOf(environmentId, connectorServices),
    connectorServices,
  );
  const view = proposalCardView({
    catalogueId: props.catalogueId,
    purpose: props.purpose,
    dismissed: props.dismissed,
    githubOwner: props.repository?.owner ?? null,
    environment,
    services,
    connectReady,
  });

  const hide = view.kind === "hidden";
  if (hide !== hidden) setHidden(hide);
  const environments = useEnvironmentListQuery(
    listRead && (hide ? "on-mount" : listRead),
  );
  return {
    placement,
    environment,
    environmentId,
    environments,
    connectorServices,
    services,
    view,
  };
}

function LiveCard(
  props: ProposalProps & { readonly restrictPersonal: boolean },
) {
  const session = useChatTileSession();
  const reader = useProposalReader(session);
  const mayDismiss = useCanDismissConnect();
  const binding = useHostBinding();
  const registeredConnect = useUnifiedConnectorConnect();
  const forBot = useCardForBot(props.catalogueId, reader);
  const [connecting, setConnecting] = useState(false);
  const connectingRef = useRef(false);
  const connect =
    props.connect !== undefined ? props.connect : registeredConnect;
  const {
    placement,
    environment,
    environmentId,
    environments,
    connectorServices,
    services,
    view,
  } = useLiveProposalView(props, session, connect !== null);
  const { access, settled, personal, environmentLabel, labelRefusal } =
    proposalDestination({
      environmentId,
      environments,
      view,
      reader,
      github: props.catalogueId === "github",
      restrictPersonal: props.restrictPersonal,
    });
  // Nothing on the card connects or dismisses.
  const locked = access !== "full";
  useProposalReread({
    repository: props.repository,
    view,
    reader,
    readOnly: locked,
    environmentId,
    placement,
    environments,
  });
  const connection = useConnectorReturn(
    locked ? null : environmentId,
    props.catalogueId,
    null,
  );
  const transcript = useMaybeChatTranscript();
  const placementHostId = transcript === null ? null : transcript.hostId;
  const verdict = useProposalVerdict(locked, settled);
  const committedRef = useRef<CommittedProposal | null>(null);
  const { blockId, catalogueId, dismissed } = props;
  useLayoutEffect(() => {
    const committed: CommittedProposal = {
      hostId: placementHostId,
      environmentId,
      binding,
      catalogueId,
      eligible: !dismissed && !verdict,
    };
    committedRef.current = committed;
    return () => {
      if (committedRef.current === committed) committedRef.current = null;
    };
  }, [
    placementHostId,
    environmentId,
    binding,
    blockId,
    catalogueId,
    dismissed,
    verdict,
  ]);
  const renderedRead = useRenderedConnectorServicesRead(
    connectorServices.answer,
  );
  const service = proposalService(connectorServices.data, catalogueId);
  const identity = JSON.stringify([
    connectorServices.viewKey,
    blockId,
    catalogueId,
    verdict,
  ]);
  const [owner, setOwner] = useState(identity);
  const [github, setGithub] = useState<GithubChoice | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  if (identity !== owner) {
    setOwner(identity);
    setGithub(null);
    setRefusal(null);
  }
  const { act, dismissPending, hostCanAct, hostCanAdd } = useProposalAction(
    session,
    blockId,
  );
  const presentation = proposalReturnPresentation({
    connection,
    view,
    services,
    readFailed: connectorServices.isError,
    access,
  });
  const connectedBy = useConnectedBy(
    namedConnection(service, environmentId, presentation.connected, access),
    props.ended !== undefined,
  );
  const { dismissDisabled, addDisabled, connectDisabled } = proposalActions({
    reader,
    mayDismiss,
    locked,
    dismissPending,
    connecting,
    session,
    dismiss: props.dismiss,
    hostCanAct,
    hostCanAdd,
    active: presentation.active,
    environmentLabel,
    view,
  });
  if (shouldClearRefusal(refusal, presentation.active, connectorServices.error))
    setRefusal(null);

  useConnectorServicesWatch(
    environmentId,
    !connecting &&
      isUndecided(view, environmentId, props.ended, service) &&
      presentation.waitsForList,
  );

  const onDismiss = (): void =>
    void act("dismiss", dismissDisabled, props.dismiss);
  const tellReached = addDisabled
    ? null
    : () => act("added", addDisabled, props.dismiss);

  function captureConnectPress(_input: void): CapturedConnectPress {
    const committed = committedRef.current;
    const row = service;
    if (committed === null || !committed.eligible || connect === null) {
      throw new Error("Could not connect.");
    }
    if (connection) dismissFailedReturn(connection);
    if (
      row === undefined ||
      renderedRead === null ||
      !renderedRead.accessCurrent()
    ) {
      setRefusal(CONNECT_FAILED);
      throw new Error("Could not connect.");
    }
    // A list another failure made unreadable is not this card leaving.
    const lifetime = (): boolean =>
      renderedRead.cloud.onOriginSignIn() &&
      renderedRead.auth.currentAuthEra().identity === renderedRead.viewerId &&
      committedRef.current === committed;
    setRefusal(null);
    connectingRef.current = true;
    setConnecting(true);
    return {
      continuation: renderedRead,
      row,
      again: view.kind === "connect" && view.forNotes,
      githubConnected: (choice) => {
        if (lifetime()) setGithub(choice);
      },
      forBot,
      connect,
      current: () => renderedRead.accessCurrent() && lifetime(),
      lifetime,
      refused: (code, failed) => {
        if (
          lifetime() &&
          !isAccessDenial(code) &&
          !listDenied(renderedRead.query.state.error)
        )
          setRefusal(failed?.line ?? connectRefusalLine(code));
      },
    };
  }

  const connectPress = usePressCapturedMutation(captureConnectPress, {
    mutationFn: (_input: void, captured) =>
      runConnectPress(captured, () => {
        connectingRef.current = false;
        setConnecting(false);
      }),
  });

  function onConnect(): void {
    if (connectingRef.current || connectDisabled) return;
    connectPress.mutate(undefined);
  }

  if (view.kind === "hidden") {
    return dismissed ? (
      <DismissedConnectorProposal
        kind="Connector"
        blockId={blockId}
        name={dismissedProposalTitle(catalogueId, props.repository)}
        reopen={
          mayDismiss && props.repository?.state !== "added" ? (
            <AskConnectorAgain blockId={blockId} />
          ) : null
        }
        renderRequest={props.renderRequest}
      />
    ) : null;
  }
  const { repository, renderRequest } = props;
  const offer = connectOffer(view, environment, services, personal !== null);
  if (showsRepositoryCard(repository, locked, view)) {
    return renderRepositoryProposal({
      blockId,
      repository,
      renderRequest,
      // To a teammate it is the title alone: the request isn't theirs.
      readOnly: locked || reader !== "answer",
      environmentId,
      services,
      renderedRead,
      waiting: presentation.active,
      connectOffer: offer,
      listAnswered: connectorServices.isFetchedAfterMount,
      dismissDisabled,
      onDismiss,
      tellReached,
    });
  }
  return (
    <LiveCardFace
      card={props}
      ended={props.ended}
      access={access}
      view={view}
      active={presentation.active}
      refused={failureHasActions(presentation.controls, catalogueId)}
      environmentId={environmentId}
      environmentLabel={environmentLabel}
      catalogueId={catalogueId}
      controls={presentation.controls}
      connection={connection}
      line={proposalRefusalLine(labelRefusal, refusal, presentation.connected)}
      services={connectorServices}
      service={service}
      personal={personal}
      read={renderedRead}
      connected={presentation.plainlyConnected}
      connectedBy={connectedBy}
      workspace={proposalWorkspace(service, github)}
      connectOffer={offer}
      showDismiss={offersDismiss(reader, mayDismiss, props.dismiss, hostCanAct)}
      connectDisabled={connectDisabled}
      dismissDisabled={dismissDisabled}
      onConnect={onConnect}
      onDismiss={onDismiss}
    />
  );
}

type LiveCardFaceProps = ProposalStandingProps & {
  readonly card: Pick<ProposalProps, "blockId" | "purpose" | "renderRequest">;
  readonly view: Exclude<ProposalCardView, { readonly kind: "hidden" }>;
  readonly connected: boolean;
  readonly connectedBy: string | null;
  readonly workspace: string | null | undefined;
  readonly connectOffer: Offer;
  readonly showDismiss: boolean;
  readonly dismissDisabled: boolean;
  readonly onDismiss: () => void;
};

/** What ended, with the way back. */
function EndedCardFace(
  props: LiveCardFaceProps & { readonly ended: EndedConnection },
): ReactNode {
  const { access, view, ended, environmentId } = props;
  const account = props.workspace ?? null;
  if (endedByWebhook(ended) && environmentId !== null)
    return (
      <ConnectorWebhookCard
        name={view.name}
        catalogueId={props.catalogueId}
        ended={ended}
        service={props.connected ? (props.service ?? null) : null}
        account={account}
        environmentId={environmentId}
        environmentLabel={props.environmentLabel ?? null}
        access={access}
      />
    );
  const connects =
    access === "full" && view.kind === "connect" && !proposalWaiting(props);
  return (
    <ConnectorEndedCard
      name={view.name}
      catalogueId={props.catalogueId}
      ended={ended}
      over={
        props.connected
          ? {
              title: `${view.name} connected`,
              detail: connectedAgainDetail(account, props.connectedBy),
            }
          : null
      }
      standing={access === "read-only" ? null : <ProposalStanding {...props} />}
      action={
        connects
          ? {
              label: ended.reason === "access_ended" ? "Reconnect" : "Connect",
              disabled: props.connectDisabled,
              onPress: props.onConnect,
            }
          : null
      }
    />
  );
}

/** What ended, or what the bot proposes. */
function LiveCardFace(props: LiveCardFaceProps): ReactNode {
  const { card, access, view, ended, onConnect } = props;
  if (ended !== undefined) return <EndedCardFace {...props} ended={ended} />;
  const waiting = proposalWaiting(props);
  const standing = <ProposalStanding {...props} />;
  return (
    <ConnectorProposalCard
      blockId={card.blockId}
      catalogueId={props.catalogueId}
      readOnly={access === "read-only"}
      renderRequest={card.renderRequest}
      name={view.name}
      addedBot={undefined}
      place={undefined}
      environmentLabel={props.environmentLabel}
      standing={standing}
      workspace={props.workspace}
      connectedBy={props.connectedBy}
      forNotes={card.purpose === "notes"}
      toolsAlone={connectsJiraTools(props.service)}
      waiting={waiting}
      connected={props.connected}
      dismissed={false}
      connectOffer={props.connectOffer}
      showDismiss={props.showDismiss}
      reconnect={view.kind === "connect" ? view.reconnect : false}
      connectDisabled={props.connectDisabled}
      dismissDisabled={props.dismissDisabled}
      onConnect={onConnect}
      onDismiss={props.onDismiss}
    />
  );
}
