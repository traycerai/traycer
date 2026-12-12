import {
  use,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EnvironmentConnectorsResponse } from "@traycer/protocol/environment/connector-installs";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import type {
  EnvironmentCloud,
  EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import { ChatStatusReadOnlyContext } from "@/components/chat/chat-status-capabilities";
import {
  useChatTileSession,
  type ChatTileSessionValue,
} from "@/components/chat/chat-tile-session-context";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import {
  useHostOwnEnvironment,
  type HostPlacement,
} from "@/hooks/environment/use-host-own-environment";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta, subscribeSignInMoved } from "@/lib/auth/sign-in-moves";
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
import {
  loadProposalServices,
  proposalAuthFromMeta,
  proposalAuthInstanceKey,
  proposalAuthorizationEpoch,
  proposalServicesMeta,
  proposalServicesQueryKey,
  proposalServicesRefused,
  proposalServicesViewAllowed,
  readProposalServicesRefusal,
  retryProposalServicesRead,
  subscribeProposalAuthorizationEpoch,
  type ProposalServicesAnswer,
  type ProposalServicesLoad,
} from "./connector-proposal-services-era";

export type ProposalServicesReader = (
  cloud: EnvironmentCloud,
  environmentId: string,
) => Promise<EnvironmentConnectorsResponse>;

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

function servicesReadOf(
  enabled: boolean,
  refused: boolean,
  query: {
    readonly isError: boolean;
    readonly isPending: boolean;
    readonly data: ProposalServicesAnswer | undefined;
  },
): ProposalServicesRead {
  if (!enabled) return { kind: "idle" };
  if (refused) return { kind: "closed" };
  if (query.isPending) return { kind: "pending" };
  if (query.isError || query.data === undefined) return { kind: "closed" };
  return { kind: "success", connectors: query.data.value.connectors };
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

interface ProposalServicesGate {
  readonly services: ProposalServicesRead;
  readonly allowedNow: () => boolean;
}

function useProposalServicesRead(
  environmentId: string | null,
  cloudSource: EnvironmentCloudSource | null,
  viewerId: string,
  reader: ProposalServicesReader,
): ProposalServicesGate {
  const auth = useHostBinding()?.auth ?? null;
  const queryClient = useQueryClient();
  const subscribeGeneration = useCallback(
    (listener: () => void) =>
      auth === null ? () => undefined : subscribeSignInMoved(auth, listener),
    [auth],
  );
  const generation = useSyncExternalStore(
    subscribeGeneration,
    () => auth?.currentAuthEra().credentialGeneration ?? -1,
    () => -1,
  );
  const authzEpoch = useSyncExternalStore(
    subscribeProposalAuthorizationEpoch,
    proposalAuthorizationEpoch,
    proposalAuthorizationEpoch,
  );
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const instance = proposalAuthInstanceKey(auth);
  const scope: Omit<ProposalServicesLoad, "signal"> = {
    environmentId,
    cloudSource,
    reader,
    authorized,
    viewerId,
    generation,
    authzEpoch,
    instance,
    auth,
    client: queryClient,
  };
  const enabled =
    environmentId !== null &&
    cloudSource !== null &&
    viewerId.length > 0 &&
    authorized &&
    auth !== null;
  const query = useQuery(
    queryOptions({
      queryKey: proposalServicesQueryKey({
        environmentId,
        viewerId,
        instance,
        generation,
        authzEpoch,
        authorized,
        cloudSource,
        reader,
      }),
      enabled,
      retry: retryProposalServicesRead,
      meta: proposalServicesMeta(
        signInReadMeta(viewerId.length > 0 ? viewerId : null, null),
        auth,
      ),
      queryFn: ({ signal, client, meta }) =>
        loadProposalServices({
          environmentId,
          cloudSource,
          reader,
          authorized,
          viewerId,
          generation,
          authzEpoch,
          instance,
          auth: proposalAuthFromMeta(meta),
          client,
          signal,
        }),
    }),
  );
  const cached = queryClient.getQueryCache().find({
    queryKey: proposalServicesQueryKey(scope),
    exact: true,
  });
  const refused =
    enabled &&
    proposalServicesRefused({
      auth,
      environmentId,
      viewerId,
      query: cached,
      data: query.data,
      error: query.error,
    });
  const allowedNow = (): boolean =>
    proposalServicesViewAllowed({ auth, environmentId, viewerId }) &&
    !readProposalServicesRefusal(scope);
  return { services: servicesReadOf(enabled, refused, query), allowedNow };
}

function proposalDismissDisabled(
  busy: boolean,
  session: ChatTileSessionValue | null,
  dismiss: ((request: ChatConnectorProposalRequest) => void) | undefined,
  client: object | null,
): boolean {
  return busy || session === null || (dismiss === undefined && client === null);
}

function proposalConnectDisabled(
  busy: boolean,
  view: ProposalCardView,
): boolean {
  return busy || view.kind !== "connect" || !view.connectEnabled;
}

export function ConnectorProposalLive(props: {
  readonly blockId: string;
  readonly catalogueId: string;
  readonly dismissed: boolean;
  readonly environmentResolver: ProposalEnvironmentResolver | undefined;
  readonly servicesReader: ProposalServicesReader | undefined;
  readonly connect: UnifiedConnectorConnect | null | undefined;
  readonly dismiss:
    | ((request: ChatConnectorProposalRequest) => void)
    | undefined;
  readonly cloudSource: EnvironmentCloudSource | null | undefined;
}) {
  const session = useChatTileSession();
  const readOnly = use(ChatStatusReadOnlyContext);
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
  const viewerId = useCloudChatViewerId();
  const registeredConnect = useUnifiedConnectorConnect();
  const [connecting, setConnecting] = useState(false);
  const connectingRef = useRef(false);

  const reader = props.servicesReader ?? listConfigurationConnectors;
  const cloudSource =
    props.cloudSource !== undefined ? props.cloudSource : environmentCloud;
  const connect =
    props.connect !== undefined ? props.connect : registeredConnect;
  const livePlacement = props.environmentResolver === undefined;

  const environmentSubject = environmentSubjectOf(session);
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
  const environment = livePlacement ? placed : injected;
  const environmentId =
    environment.kind === "environment" ? environment.environmentId : null;
  const servicesRead = useProposalServicesRead(
    environmentId,
    cloudSource,
    viewerId,
    reader,
  );
  const services = servicesRead.services;
  const view = proposalCardView({
    catalogueId: props.catalogueId,
    dismissed: props.dismissed,
    environment,
    services,
    connectReady: connect !== null,
  });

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
    client,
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

  function captureConnectPress(_input: void): {
    readonly environmentId: string;
    readonly catalogueId: string;
    readonly viewerId: string;
    readonly connect: UnifiedConnectorConnect;
  } {
    if (
      connectDisabled ||
      connect === null ||
      environmentId === null ||
      connectingRef.current ||
      !servicesRead.allowedNow()
    ) {
      throw new Error("Could not connect.");
    }
    connectingRef.current = true;
    setConnecting(true);
    return {
      environmentId,
      catalogueId: props.catalogueId,
      viewerId,
      connect,
    };
  }

  const connectPress = usePressCapturedMutation(captureConnectPress, {
    mutationFn: async (_input: void, captured, context) => {
      try {
        await Promise.resolve(
          captured.connect({
            environmentId: captured.environmentId,
            catalogueId: captured.catalogueId,
          }),
        );
        await context.client.invalidateQueries({
          queryKey: connectorProposalQueryKeys.services({
            environmentId: captured.environmentId,
            viewerId: captured.viewerId,
          }),
        });
      } finally {
        connectingRef.current = false;
        setConnecting(false);
      }
    },
  });

  function onConnect(): void {
    connectPress.mutate(undefined);
  }

  if (view.kind === "hidden") return null;
  return (
    <ConnectorProposalCard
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
