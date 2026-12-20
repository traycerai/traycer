import { GithubFeedback } from "@/components/settings/environment/github-connector-row";
import { useWindowHostOwnership } from "@/hooks/environment/use-window-host-is-team-computer";
import {
  configurationRoleOf,
  mayChangeConfiguration,
  personalReadOnlyOnTeamComputer,
} from "@/components/settings/environment/configuration-source";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useGithubConnect } from "@/hooks/environment/use-github-connect";
import { useCanEditProposals } from "./trigger-proposal-context";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  ConnectorServiceActionSnapshot,
  EnvironmentConnectorsResponse,
} from "@traycer/protocol/environment/connector-installs";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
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

function renderedActionSnapshot(input: {
  readonly client: QueryClient;
  readonly query: Query;
  readonly catalogueId: string;
  readonly sequence: number;
}): ConnectorServiceActionSnapshot | null {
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
  return row.actionSnapshot;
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
) {
  const placed = useTranscriptPlacement(
    dismissed,
    catalogueId,
    resolver === undefined,
  );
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
  const environment =
    resolver === undefined ? placed : environmentReadOf(enabled, query);
  return {
    environment,
    environmentId:
      environment.kind === "environment" ? environment.environmentId : null,
  };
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
    const actionSnapshot = renderedActionSnapshot({
      client,
      query: captured.continuation.query,
      catalogueId: captured.catalogueId,
      sequence: captured.continuation.answer.sequence,
    });
    if (actionSnapshot === null) {
      throw new Error("Could not connect.");
    }
    await Promise.resolve(
      captured.connect({
        environmentId: captured.continuation.environmentId,
        catalogueId: captured.catalogueId,
        current: captured.current,
        lifetime: captured.lifetime,
        captured: captured.continuation,
        actionSnapshot,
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

export function ConnectorProposalLive(props: {
  readonly renderRequest?: RenderProposalRequest | undefined;
  readonly blockId: string;
  readonly catalogueId: string;
  readonly dismissed: boolean;
  readonly environmentResolver: ProposalEnvironmentResolver | undefined;
  readonly connect: UnifiedConnectorConnect | null | undefined;
  readonly dismiss:
    | ((request: ChatConnectorProposalRequest) => void)
    | undefined;
}) {
  const session = useChatTileSession();
  const readOnly = !useCanEditProposals() || session === null;
  const binding = useHostBinding();
  const sessionHostId = session === null ? null : session.hostId;
  const client = useMemo(
    () =>
      sessionHostId === null
        ? null
        : resolveNamedHostClient(binding, sessionHostId),
    [binding, sessionHostId],
  );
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

  const environmentSubject = environmentSubjectOf(session);
  const { environment, environmentId } = useProposalEnvironmentRead(
    session,
    props.dismissed,
    props.catalogueId,
    props.environmentResolver,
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
  const connectorServices = useConnectorServices(environmentId);
  const services = proposalServicesOf(environmentId, connectorServices);
  const view = proposalCardView({
    catalogueId: props.catalogueId,
    dismissed: props.dismissed,
    environment,
    services,
    connectReady: catalogueId === "github" || connect !== null,
  });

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
        blockId: props.blockId,
      }),
    },
  });

  const busy = readOnly || dismissMutation.isPending || connecting;
  const dismissDisabled = proposalDismissDisabled(
    busy,
    session,
    props.dismiss,
    client !== null && dismissSupported,
  );
  const connectDisabled = proposalConnectDisabled(busy, view);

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
  if (catalogueId === "github" && environmentId !== null) {
    return (
      <GithubProposal
        key={JSON.stringify([
          blockId,
          placementHostId,
          connectorServices.viewKey,
          readOnly,
        ])}
        readOnly={readOnly}
        renderRequest={props.renderRequest}
        services={connectorServices}
        environmentId={environmentId}
        view={view}
        dismissDisabled={dismissDisabled}
        busy={busy}
        onDismiss={onDismiss}
      />
    );
  }
  return (
    <ConnectorProposalCard
      readOnly={readOnly}
      renderRequest={props.renderRequest}
      name={view.name}
      connected={view.kind === "connected"}
      dismissed={false}
      showConnect={view.kind === "connect"}
      connectDisabled={connectDisabled}
      dismissDisabled={dismissDisabled}
      onConnect={onConnect}
      onDismiss={onDismiss}
    />
  );
}

function GithubProposal(props: {
  readonly readOnly: boolean;
  readonly renderRequest: RenderProposalRequest | undefined;
  readonly services: ConnectorServicesResult;
  readonly environmentId: string;
  readonly view: Exclude<ProposalCardView, { kind: "hidden" }>;
  readonly busy: boolean;
  readonly dismissDisabled: boolean;
  readonly onDismiss: () => void;
}) {
  const list = useEnvironmentListQuery(true);
  const descriptor = list.data?.environments.find(
    (item) => item.environmentId === props.environmentId,
  );
  const windowOwnership = useWindowHostOwnership();
  const canEdit =
    !props.busy &&
    list.isSuccess &&
    descriptor !== undefined &&
    !personalReadOnlyOnTeamComputer(
      descriptor.ownerKind === "user" ? "personal" : "team",
      windowOwnership !== "not-team",
    ) &&
    mayChangeConfiguration(configurationRoleOf(descriptor));
  const github = useGithubConnect(
    props.services,
    canEdit,
    props.environmentId,
    () => undefined,
  );
  const pending = github.busy || github.message !== null;
  return (
    <ConnectorProposalCard
      readOnly={props.readOnly}
      renderRequest={props.renderRequest}
      name={props.view.name}
      connected={props.view.kind === "connected" && !pending}
      dismissed={false}
      showConnect={canEdit ? github.row !== undefined || github.busy : false}
      connectDisabled={!canEdit}
      connectPending={github.busy}
      dismissDisabled={props.dismissDisabled || github.busy}
      onConnect={github.connect}
      onDismiss={props.onDismiss}
    >
      {pending ? (
        <div className="px-3 pb-2">
          <GithubFeedback connection={github} />
        </div>
      ) : null}
    </ConnectorProposalCard>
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
