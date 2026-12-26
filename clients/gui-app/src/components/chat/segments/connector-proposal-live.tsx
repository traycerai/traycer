import { useWindowHostOwnership } from "@/hooks/environment/use-window-host-is-team-computer";
import {
  configurationRoleOf,
  mayChangeConfiguration,
  personalReadOnlyOnTeamComputer,
} from "@/components/settings/environment/configuration-source";
import {
  githubChoiceMatches,
  type GithubChoice,
} from "@/components/settings/environment/connector-selection";
import {
  useCanDismissConnect,
  useCanEditProposals,
  useCanWriteBesideProposals,
} from "./trigger-proposal-context";
import {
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
  type ConnectorServicesRenderedContinuation,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import { useRereadOnReturn } from "@/hooks/environment/use-reread-after-add-to-team";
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
import {
  proposalFindUnitId,
  proposedRepositoryTitle,
} from "./proposal-card-text";
import type { RenderProposalRequest } from "./request-shell";
import { ConnectorProposalApproval } from "./connector-proposal-approval";
import type { Offer } from "./answer-offer";
import { ConnectorProposalCard } from "./connector-proposal-card";
import { ConnectorProposalViewer } from "./connector-proposal-viewer";
import {
  AddedRepositoryCard,
  AskedRepositoryCard,
  type ProposedRepository,
  type TellReached,
} from "./github-repository-proposal";
import {
  useUnifiedConnectorConnect,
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
import { chatIdOf, useProposalDismiss } from "./use-proposal-dismiss";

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
    return { kind: "success", connectors: services.data.connectors };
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

function environmentSubjectOf(session: ChatTileSessionValue | null): {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerUserId: null;
} {
  if (session === null) {
    return { taskId: "", chatId: "", ownerUserId: null };
  }
  return {
    taskId: session.epicId,
    chatId: chatIdOf(session.address),
    ownerUserId: null,
  };
}

function useProposalEnvironmentRead(
  session: ChatTileSessionValue | null,
  dismissed: boolean,
  catalogueId: string,
  resolver: ProposalEnvironmentResolver | undefined,
): ProposalEnvironmentRead {
  const subject = environmentSubjectOf(session);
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
    asked ? "at-once" : false,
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
  readonly connect: UnifiedConnectorConnect;
  /** The press may still go on: its access holds and the proposal is unchanged. */
  readonly current: () => boolean;
  /** The card is still on screen for the same person and proposal. */
  readonly lifetime: () => boolean;
  readonly refused: (code: string, failed: ReturnView | null) => void;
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
        refused: captured.refused,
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

/**
 * A refresh that fails takes the card away from no teammate: it stands on the
 * last list. The owner's card says that connecting is unavailable instead.
 */
function proposalEnvironments(
  reader: ProposalReader,
  read: UseQueryResult<EnvironmentListResponseV11, HostRpcError>,
) {
  return read.isSuccess || reader === "write"
    ? read.data?.environments
    : undefined;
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
  const descriptor = proposalEnvironments(input.reader, environments)?.find(
    (item) => item.environmentId === environmentId,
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
  const access = proposalAccess(readOnly, mayChange);
  const missingLabel =
    access === "full" &&
    view.kind === "connect" &&
    !environmentLabel &&
    (environments.isError || environments.isSuccess);
  if (!missingLabel)
    return { access, settled, environmentLabel, labelRefusal: null };
  return {
    access,
    settled,
    environmentLabel,
    labelRefusal: environments.isError
      ? "connector_return_unavailable"
      : "environment_not_found",
  };
}

function proposalReturnPresentation(input: {
  readonly connection: ReturnView | null;
  readonly view: ProposalCardView;
  readonly services: ProposalServicesRead;
  /** The last read failed, so `services` may be an older list. */
  readonly readFailed: boolean;
  readonly locked: boolean;
}) {
  const { connection, view, services, readFailed, locked } = input;
  const active = connection !== null && connection.state.kind !== "failed";
  return {
    active,
    /** A sign-in under way brings its own news, but no list it can't read. */
    waitsForList: !active || readFailed,
    connected: !active && !connection?.github && view.kind === "connected",
    controls:
      (active || connection?.github || view.kind !== "connected") &&
      !locked &&
      !readFailed &&
      services.kind === "success"
        ? connection
        : null,
  };
}

interface ProposalReturn {
  readonly controls: ReturnView | null;
  readonly connection: ReturnView | null;
  readonly line: string | null;
  readonly environmentLabel: string | undefined;
  readonly services: ConnectorServicesResult;
}

function proposalReturnControls(input: ProposalReturn): ReactNode {
  const { controls, connection, line, environmentLabel, services } = input;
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
  readonly access: ProposalAccess;
  readonly view: ProposalCardView;
  readonly active: boolean;
  readonly environmentId: string | null;
  readonly environmentLabel: string | undefined;
}

/** Who the card waits for, when that isn't the person reading it. */
function proposalWaitsFor(input: ProposalWait): "admin" | "teammate" | null {
  const { access, view, active } = input;
  if (active || access === "read-only" || view.kind !== "connect") return null;
  if (view.approval !== null && input.environmentId !== null) return "admin";
  return access === "viewer" && input.environmentLabel ? "teammate" : null;
}

/** The card waits, so its own Connect and "Not now" are away. */
function proposalWaiting(input: ProposalWait): boolean {
  return input.active || proposalWaitsFor(input) !== null;
}

/** Whether the card has a Connect: until its reads are in, it may. */
function connectOffer(
  view: ProposalCardView,
  environment: ProposalEnvironmentRead,
  services: ProposalServicesRead,
): Offer {
  if (view.kind === "connect") return "ready";
  return environment.kind === "pending" || services.kind === "pending"
    ? "waiting"
    : "gone";
}

/** What stands under the card's title. */
function ProposalStanding(
  props: ProposalWait &
    ProposalReturn & {
      readonly connectDisabled: boolean;
      readonly onConnect: () => void;
    },
): ReactNode {
  const { access, view, environmentId, environmentLabel } = props;
  const waitsFor = proposalWaitsFor(props);
  const attempt = proposalReturnControls(props);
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
          mayChange={access === "full"}
          connectDisabled={props.connectDisabled}
          onConnect={props.onConnect}
        />
      </>
    );
  }
  if (waitsFor === "teammate" && environmentLabel) {
    return (
      <ConnectorProposalViewer
        name={view.name}
        environmentLabel={environmentLabel}
      />
    );
  }
  return attempt;
}

/** Whether somebody else can still change what the card shows. */
function isUndecided(input: {
  readonly view: ProposalCardView;
  readonly environmentId: string | null;
  readonly connecting: boolean;
  readonly waitsForList: boolean;
}): boolean {
  const { view } = input;
  return (
    !input.connecting &&
    input.waitsForList &&
    input.environmentId !== null &&
    (view.kind === "connect" || view.kind === "dismiss-only")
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
 * While the card of a repository is open, reads again on every return to the
 * app what the card stands on: whoever gives the environment's GitHub user
 * access can be someone else, on another day. A read that failed leaves only the
 * card's title, so it is read again too.
 */
function useRepositoryReread(input: {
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
  const shown =
    input.reader === "answer" &&
    view.kind !== "hidden" &&
    showsRepositoryCard(input.repository, readOnly, view);
  const unread = placement.failed || environments.isError;
  useRereadOnReturn(shown && (!readOnly || unread), async () => {
    if (placement.failed) placement.retry();
    // Several open cards return together: one read serves them all.
    const joined = { cancelRefetch: false };
    if (environments.isError) await environments.refetch(joined);
    if (environmentId === null) return;
    await Promise.all(
      [
        connectorServicesScopeKey(environmentId, viewerId),
        environmentQueryKeys.githubAccounts(environmentId, viewerId),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey }, joined)),
    );
  });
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
  readonly dismissed: boolean;
  /** The proposal is to add this repository to its GitHub account. */
  readonly repository: ProposedRepository | undefined;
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
      epicId: session.epicId,
      chatId: chatIdOf(session.address),
      blockId,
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

function LiveCard(
  props: ProposalProps & { readonly restrictPersonal: boolean },
) {
  const session = useChatTileSession();
  const reader = useProposalReader(session);
  const mayDismiss = useCanDismissConnect();
  const binding = useHostBinding();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const registeredConnect = useUnifiedConnectorConnect();
  const [connecting, setConnecting] = useState(false);
  const connectingRef = useRef(false);
  const connect =
    props.connect !== undefined ? props.connect : registeredConnect;
  const livePlacement = props.environmentResolver === undefined;

  const placement = useTranscriptPlacement(
    props.dismissed,
    props.catalogueId,
    livePlacement,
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
  const environments = useEnvironmentListQuery(listRead);
  const connectorServices = useConnectorServices(environmentId);
  const services = proposalServicesOf(environmentId, connectorServices);
  const view = proposalCardView({
    catalogueId: props.catalogueId,
    dismissed: props.dismissed,
    githubOwner: props.repository?.owner ?? null,
    environment,
    services,
    connectReady: connect !== null,
  });

  const { access, settled, environmentLabel, labelRefusal } =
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
  useRepositoryReread({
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
  // A list that is only loading keeps the verdict a press was made under.
  const [verdict, setVerdict] = useState(locked);
  if (settled && verdict !== locked) setVerdict(locked);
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
    locked,
  });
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
    isUndecided({
      view,
      environmentId,
      connecting,
      waitsForList: presentation.waitsForList,
    }),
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
      githubConnected: (choice) => {
        if (lifetime()) setGithub(choice);
      },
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
    return dismissed
      ? dismissedConnector(
          blockId,
          dismissedProposalTitle(catalogueId, props.repository),
          props.renderRequest,
        )
      : null;
  }
  const { repository, renderRequest } = props;
  const offer = connectOffer(view, environment, services);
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
  const wait: ProposalWait = {
    catalogueId,
    access,
    view,
    active: presentation.active,
    environmentId,
    environmentLabel,
  };
  return (
    <ConnectorProposalCard
      blockId={blockId}
      catalogueId={catalogueId}
      readOnly={access === "read-only"}
      renderRequest={props.renderRequest}
      name={view.name}
      environmentLabel={environmentLabel}
      standing={
        <ProposalStanding
          {...wait}
          controls={presentation.controls}
          connection={connection}
          line={proposalRefusalLine(
            labelRefusal,
            refusal,
            presentation.connected,
          )}
          services={connectorServices}
          connectDisabled={connectDisabled}
          onConnect={onConnect}
        />
      }
      workspace={proposalWorkspace(service, github)}
      waiting={proposalWaiting(wait)}
      connected={presentation.connected}
      dismissed={false}
      connectOffer={offer}
      showDismiss={offersDismiss(reader, mayDismiss, props.dismiss, hostCanAct)}
      reconnect={view.kind === "connect" ? view.reconnect : false}
      connectDisabled={connectDisabled}
      dismissDisabled={dismissDisabled}
      onConnect={onConnect}
      onDismiss={onDismiss}
    />
  );
}

function dismissedConnector(
  blockId: string,
  name: string | null,
  renderRequest: RenderProposalRequest | undefined,
) {
  if (name === null || renderRequest === undefined) return null;
  return renderRequest({
    kind: "Connector",
    readOnly: true,
    subject: name,
    verdict: "Dismissed",
    body: (
      <span
        data-testid="connector-proposal"
        data-chat-find-unit={proposalFindUnitId(blockId)}
      >
        {name}
      </span>
    ),
    footer: null,
  });
}
