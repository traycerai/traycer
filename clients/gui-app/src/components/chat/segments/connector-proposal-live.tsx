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
import { useCanEditProposals } from "./trigger-proposal-context";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  canCancelReturn,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { connectRefusalLine } from "@/components/settings/environment/connector-refusal";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import {
  ConnectorReturnCancel,
  ConnectorReturnControls,
} from "@/components/settings/environment/connector-return-controls";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  EnvironmentConnectorSummary,
  EnvironmentConnectorsResponse,
} from "@traycer/protocol/environment/connector-installs";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useChatTileSession,
  type ChatTileSessionValue,
} from "@/components/chat/chat-tile-session-context";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import {
  useHostOwnEnvironment,
  type HostPlacement,
} from "@/hooks/environment/use-host-own-environment";
import {
  captureConnectorServicesContinuation,
  captureRenderedConnectorServices,
  connectorServicesScopeKey,
  retireConnectorServicesRead,
  useConnectorServices,
  type ConnectorServicesRenderedContinuation,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  connectorProposalMutationKeys,
  connectorProposalQueryKeys,
} from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { ChatSessionAddress } from "@/stores/chats/session-registry";
import type { RenderProposalRequest } from "./request-shell";
import { ConnectorProposalCard } from "./connector-proposal-card";
import {
  useUnifiedConnectorConnect,
  type UnifiedConnectorConnect,
} from "./connector-proposal-connect";
import {
  connectorCatalogueName,
  proposalCardView,
  type ProposalCardView,
  type ProposalEnvironmentAnswer,
  type ProposalEnvironmentRead,
  type ProposalEnvironmentResolver,
  type ProposalServicesRead,
} from "./connector-proposal-policy";

function chatIdOf(address: ChatSessionAddress): string {
  return typeof address === "string" ? address : address.chatId;
}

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

function renderedService(input: {
  readonly client: QueryClient;
  readonly query: Query;
  readonly catalogueId: string;
  readonly sequence: number;
}): EnvironmentConnectorSummary | null {
  const answer = input.client.getQueryData<{
    readonly value: EnvironmentConnectorsResponse;
    readonly sequence: number;
  }>(input.query.queryKey);
  if (
    answer === undefined ||
    input.query.state.data !== answer ||
    answer.sequence !== input.sequence
  ) {
    return null;
  }
  const row = answer.value.connectors.find(
    (connector) => connector.catalogueId === input.catalogueId,
  );
  if (row === undefined) return null;
  return row;
}

function proposalServicesOf(
  environmentId: string | null,
  services: ConnectorServicesResult,
): ProposalServicesRead {
  if (environmentId === null) return { kind: "idle" };
  if (!services.isViewAllowed() || services.accessRefused) {
    return { kind: "closed" };
  }
  if (services.isPending) return { kind: "pending" };
  if (services.isError || services.data === undefined) {
    return { kind: "closed" };
  }
  return { kind: "success", connectors: services.data.connectors };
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
): ProposalEnvironmentRead {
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
  const placement = useHostOwnEnvironment(client, hostId, asked);
  return proposalPlacementRead(asked, placement);
}

/** `hostCanDismiss`: the session's host is reachable and has the method. */
function proposalDismissDisabled(
  busy: boolean,
  session: ChatTileSessionValue | null,
  dismiss: ((request: ChatConnectorProposalRequest) => void) | undefined,
  hostCanDismiss: boolean,
): boolean {
  return busy || session === null || (dismiss === undefined && !hostCanDismiss);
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
  readonly catalogueId: string;
  readonly connect: UnifiedConnectorConnect;
  readonly current: () => boolean;
  /**
   * The press's sign-in, view and committed proposal, without its rendered
   * answer: what the press refreshed is not a reason to call it refused.
   */
  readonly lifetime: () => boolean;
}

/**
 * The press body lives outside the card: React Compiler cannot lower a `try`
 * with `finally`, or a `throw` inside a `try`, and would leave the whole card
 * uncompiled. `settle` clears the press's busy state on every exit.
 */
async function runConnectPress(
  captured: CapturedConnectPress,
  client: QueryClient,
  settle: () => void,
): Promise<void> {
  try {
    if (!captured.current()) {
      throw new Error("Could not connect.");
    }
    const row = renderedService({
      client,
      query: captured.continuation.query,
      catalogueId: captured.catalogueId,
      sequence: captured.continuation.answer.sequence,
    });
    if (row === null) {
      throw new Error("Could not connect.");
    }
    await Promise.resolve(
      captured.connect({
        environmentId: captured.continuation.environmentId,
        catalogueId: captured.catalogueId,
        current: captured.current,
        lifetime: captured.lifetime,
        captured: captured.continuation,
        row,
        ...("github" in row
          ? { githubConnected: captured.githubConnected }
          : {}),
      }),
    );
    if (!captured.lifetime()) {
      throw new Error("Could not connect.");
    }
    await client.invalidateQueries({
      queryKey: connectorServicesScopeKey(
        captured.continuation.environmentId,
        captured.continuation.viewerId,
      ),
    });
  } catch (error) {
    if (connectorReadMissing(error)) {
      await retireConnectorServicesRead(captured.continuation);
    }
    throw error;
  } finally {
    settle();
  }
}

function proposalWorkspace(
  data: EnvironmentConnectorsResponse | undefined,
  catalogueId: string,
  github: GithubChoice | null,
) {
  const service = data?.connectors.find(
    (row) => row.catalogueId === catalogueId,
  );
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
    listEnabled: input.authorized && environmentId !== null,
  };
}

function proposalDestination(input: {
  readonly environmentId: string | null;
  readonly environments: UseQueryResult<
    EnvironmentListResponseV11,
    HostRpcError
  >;
  readonly view: ProposalCardView;
  readonly proposalReadOnly: boolean;
  readonly github: boolean;
  readonly restrictPersonal: boolean;
}) {
  const { environmentId, environments, view } = input;
  const descriptor = environments.isSuccess
    ? environments.data.environments.find(
        (item) => item.environmentId === environmentId,
      )
    : undefined;
  const readOnly =
    input.proposalReadOnly ||
    (input.github &&
      (!descriptor ||
        personalReadOnlyOnTeamComputer(
          descriptor.ownerKind === "user" ? "personal" : "team",
          input.restrictPersonal,
        ) ||
        !mayChangeConfiguration(configurationRoleOf(descriptor))));
  const environmentLabel = descriptor?.label;
  const missingLabel =
    !readOnly &&
    view.kind === "connect" &&
    !environmentLabel &&
    (environments.isError || environments.isSuccess);
  if (!missingLabel) return { readOnly, environmentLabel, labelRefusal: null };
  return {
    readOnly,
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
  readonly readOnly: boolean;
}) {
  const { connection, view, services, readOnly } = input;
  const active = connection !== null && connection.state.kind !== "failed";
  return {
    active,
    connected: !active && !connection?.github && view.kind === "connected",
    controls:
      (active || connection?.github || view.kind !== "connected") &&
      !readOnly &&
      services.kind === "success"
        ? connection
        : null,
  };
}

function proposalReturnControls(input: {
  readonly controls: ReturnView | null;
  readonly connection: ReturnView | null;
  readonly refusal: string | null;
  readonly environmentLabel: string | undefined;
  readonly services: ConnectorServicesResult;
}) {
  const { controls, connection, refusal, environmentLabel, services } = input;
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
  if (!refusal) return null;
  return (
    <span role="alert" className="text-destructive">
      {connectRefusalLine(refusal)}
    </span>
  );
}

function proposalActions(input: {
  readonly readOnly: boolean;
  readonly dismissPending: boolean;
  readonly connecting: boolean;
  readonly session: ChatTileSessionValue | null;
  readonly dismiss:
    | ((request: ChatConnectorProposalRequest) => void)
    | undefined;
  readonly hostCanDismiss: boolean;
  readonly active: boolean;
  readonly environmentLabel: string | undefined;
  readonly view: ProposalCardView;
}) {
  const busy = input.readOnly || input.dismissPending || input.connecting;
  return {
    dismissDisabled: proposalDismissDisabled(
      busy,
      input.session,
      input.dismiss,
      input.hostCanDismiss,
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
  readonly environmentResolver: ProposalEnvironmentResolver | undefined;
  readonly connect: UnifiedConnectorConnect | null | undefined;
  readonly dismiss:
    | ((request: ChatConnectorProposalRequest) => void)
    | undefined;
}

export function ConnectorProposalLive(props: ProposalProps) {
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

function useProposalDismiss(
  session: ChatTileSessionValue | null,
  blockId: string,
) {
  const binding = useHostBinding();
  const environmentSubject = environmentSubjectOf(session);
  const sessionHostId = session === null ? null : session.hostId;
  const client = useMemo(
    () =>
      sessionHostId === null
        ? null
        : resolveNamedHostClient(binding, sessionHostId),
    [binding, sessionHostId],
  );
  // A host without the method is offered no Dismiss.
  const dismissSupported = useHostSupportsMethod(
    sessionHostId,
    "chat.connectorProposal",
  );
  const dismissMutation = useHostMutation({
    client,
    method: "chat.connectorProposal",
    mapVariables: (request: ChatConnectorProposalRequest) => request,
    options: {
      mutationKey: connectorProposalMutationKeys.dismiss({
        hostId: sessionHostId ?? "",
        epicId: environmentSubject.taskId,
        chatId: environmentSubject.chatId,
        blockId,
      }),
    },
  });

  return {
    dismissMutation,
    hostCanDismiss: client !== null && dismissSupported,
  };
}

function LiveCard(
  props: ProposalProps & { readonly restrictPersonal: boolean },
) {
  const session = useChatTileSession();
  const proposalReadOnly = !useCanEditProposals() || session === null;
  const binding = useHostBinding();
  const environmentCloud = useEnvironmentCloud();
  const auth = binding?.auth ?? null;
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const registeredConnect = useUnifiedConnectorConnect();
  const [connecting, setConnecting] = useState(false);
  const connectingRef = useRef(false);
  const connect =
    props.connect !== undefined ? props.connect : registeredConnect;
  const livePlacement = props.environmentResolver === undefined;

  const placed = useTranscriptPlacement(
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
  const { environment, environmentId, listEnabled } = proposalPlacement({
    livePlacement,
    placed,
    injected,
    authorized,
  });
  const environments = useEnvironmentListQuery(listEnabled);
  const connectorServices = useConnectorServices(environmentId);
  const services = proposalServicesOf(environmentId, connectorServices);
  const view = proposalCardView({
    catalogueId: props.catalogueId,
    dismissed: props.dismissed,
    environment,
    services,
    connectReady: connect !== null,
  });

  const { readOnly, environmentLabel, labelRefusal } = proposalDestination({
    environmentId,
    environments,
    view,
    proposalReadOnly,
    github: props.catalogueId === "github",
    restrictPersonal: props.restrictPersonal,
  });
  const connection = useConnectorReturn(
    readOnly ? null : environmentId,
    props.catalogueId,
    null,
  );
  const transcript = useMaybeChatTranscript();
  const placementHostId = transcript === null ? null : transcript.hostId;
  const committedRef = useRef<CommittedProposal | null>(null);
  const { blockId, catalogueId, dismissed } = props;
  useLayoutEffect(() => {
    const committed: CommittedProposal = {
      hostId: placementHostId,
      environmentId,
      binding,
      catalogueId,
      eligible: !dismissed && !readOnly,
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
    readOnly,
  ]);
  const queryClient = useQueryClient();
  const identity = JSON.stringify([
    connectorServices.viewKey,
    blockId,
    catalogueId,
    readOnly,
  ]);
  const [owner, setOwner] = useState(identity);
  const [github, setGithub] = useState<GithubChoice | null>(null);
  if (identity !== owner) {
    setOwner(identity);
    setGithub(null);
  }
  const { dismissMutation, hostCanDismiss } = useProposalDismiss(
    session,
    blockId,
  );
  const presentation = proposalReturnPresentation({
    connection,
    view,
    services,
    readOnly,
  });
  const { dismissDisabled, connectDisabled } = proposalActions({
    readOnly,
    dismissPending: dismissMutation.isPending,
    connecting,
    session,
    dismiss: props.dismiss,
    hostCanDismiss,
    active: presentation.active,
    environmentLabel,
    view,
  });

  function onDismiss(): void {
    if (dismissDisabled || session === null) return;
    const request: ChatConnectorProposalRequest = {
      epicId: session.epicId,
      chatId: chatIdOf(session.address),
      blockId: props.blockId,
      action: "dismiss",
    };
    if (props.dismiss !== undefined) {
      props.dismiss(request);
      return;
    }
    dismissMutation.mutate(request);
  }

  function captureConnectPress(_input: void): CapturedConnectPress {
    const cloud = environmentCloud === null ? null : environmentCloud();
    const continuation = captureRenderedConnectorServices({
      answer: connectorServices.answer,
      auth,
      cloud,
      authorized,
      client: queryClient,
    });
    const committed = committedRef.current;
    const handoff =
      continuation === null
        ? null
        : captureConnectorServicesContinuation({
            environmentId: continuation.environmentId,
            viewerId: continuation.viewerId,
            auth,
            cloud,
            authorized,
          });
    if (
      committed === null ||
      !committed.eligible ||
      auth === null ||
      cloud === null ||
      connectDisabled ||
      connect === null ||
      continuation === null ||
      handoff === null ||
      connectingRef.current
    ) {
      throw new Error("Could not connect.");
    }
    const current = (): boolean =>
      continuation.current() && committedRef.current === committed;
    const lifetime = (): boolean =>
      handoff.current() && committedRef.current === committed;
    connectingRef.current = true;
    setConnecting(true);
    return {
      continuation,
      catalogueId: committed.catalogueId,
      githubConnected: setGithub,
      connect,
      current,
      lifetime,
    };
  }

  const connectPress = usePressCapturedMutation(captureConnectPress, {
    mutationFn: (_input: void, captured, context) =>
      runConnectPress(captured, context.client, () => {
        connectingRef.current = false;
        setConnecting(false);
      }),
  });

  function onConnect(): void {
    connectPress.mutate(undefined);
  }

  if (view.kind === "hidden") {
    return dismissed
      ? dismissedConnector(catalogueId, props.renderRequest)
      : null;
  }
  return (
    <ConnectorProposalCard
      readOnly={readOnly}
      renderRequest={props.renderRequest}
      name={view.name}
      environmentLabel={environmentLabel}
      returnControls={proposalReturnControls({
        controls: presentation.controls,
        connection,
        refusal: labelRefusal,
        environmentLabel,
        services: connectorServices,
      })}
      workspace={proposalWorkspace(connectorServices.data, catalogueId, github)}
      waiting={presentation.active}
      connected={presentation.connected}
      dismissed={false}
      showConnect={view.kind === "connect"}
      connectDisabled={connectDisabled}
      dismissDisabled={dismissDisabled}
      onConnect={onConnect}
      onDismiss={onDismiss}
    />
  );
}

function dismissedConnector(
  catalogueId: string,
  renderRequest: RenderProposalRequest | undefined,
) {
  const name = connectorCatalogueName(catalogueId);
  if (name === null || renderRequest === undefined) return null;
  return renderRequest({
    kind: "Connector",
    readOnly: true,
    subject: name,
    verdict: "Dismissed",
    body: <span data-testid="connector-proposal">{name}</span>,
    footer: null,
  });
}
