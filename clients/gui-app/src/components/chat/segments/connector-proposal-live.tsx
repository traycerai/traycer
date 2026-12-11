import { use, useMemo, useRef, useState } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EnvironmentConnectorsResponse } from "@traycer/protocol/environment/connector-installs";
import type { ChatConnectorProposalRequest } from "@traycer/protocol/host/chat/connector-proposal";
import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import { ChatStatusReadOnlyContext } from "@/components/chat/chat-status-capabilities";
import {
  useChatTileSession,
  type ChatTileSessionValue,
} from "@/components/chat/chat-tile-session-context";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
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
  closedProposalEnvironmentResolver,
  connectorCatalogueName,
  proposalCardView,
  type ProposalCardView,
  type ProposalEnvironmentAnswer,
  type ProposalEnvironmentRead,
  type ProposalEnvironmentResolver,
  type ProposalServicesRead,
} from "./connector-proposal-policy";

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
  query: {
    readonly isError: boolean;
    readonly isPending: boolean;
    readonly data: EnvironmentConnectorsResponse | undefined;
  },
): ProposalServicesRead {
  if (!enabled) return { kind: "idle" };
  if (query.isPending) return { kind: "pending" };
  if (query.isError || query.data === undefined) return { kind: "closed" };
  return { kind: "success", connectors: query.data.connectors };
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
  resolver: ProposalEnvironmentResolver,
): ProposalEnvironmentRead {
  const subject = environmentSubjectOf(session);
  const taskId = subject.taskId;
  const chatId = subject.chatId;
  const ownerUserId = subject.ownerUserId;
  const catalogueKnown = connectorCatalogueName(catalogueId) !== null;
  const enabled = taskId.length > 0 && !dismissed && catalogueKnown;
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
        if (taskId.length === 0) {
          return Promise.resolve({ kind: "unavailable" });
        }
        return resolver.resolve({ taskId, chatId, ownerUserId });
      },
    }),
  );
  return environmentReadOf(enabled, query);
}

function useProposalServicesRead(
  environmentId: string | null,
  cloudSource: EnvironmentCloudSource | null,
  viewerId: string,
  reader: ProposalServicesReader,
): ProposalServicesRead {
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const enabled =
    environmentId !== null &&
    cloudSource !== null &&
    viewerId.length > 0 &&
    authorized;
  const query = useQuery(
    queryOptions({
      queryKey: [
        ...connectorProposalQueryKeys.services({
          environmentId: environmentId ?? "",
          viewerId,
        }),
        cloudSource,
        reader,
      ],
      enabled,
      retry: false,
      meta: signInReadMeta(viewerId.length > 0 ? viewerId : null, null),
      queryFn: async (): Promise<EnvironmentConnectorsResponse> => {
        if (cloudSource === null || environmentId === null) {
          throw new EnvironmentCloudError(
            "no_response",
            "Could not read connectors.",
          );
        }
        const cloud = cloudSource();
        if (!signInStillCurrent(cloud, viewerId)) {
          throw new EnvironmentCloudError(
            "no_response",
            "Could not read connectors.",
          );
        }
        const response = await reader(cloud, environmentId);
        if (!signInStillCurrent(cloud, viewerId)) {
          throw new EnvironmentCloudError(
            "no_response",
            "Could not read connectors.",
          );
        }
        return response;
      },
    }),
  );
  return servicesReadOf(enabled, query);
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

function signInStillCurrent(
  cloud: EnvironmentCloud,
  viewerId: string,
): boolean {
  const state = useAuthStore.getState();
  const viewerNow = state.contextMetadata?.userId ?? "";
  return (
    cloud.onOriginSignIn() &&
    viewerNow === viewerId &&
    authorizesCloudCapability(state.status)
  );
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
  const queryClient = useQueryClient();
  const [connecting, setConnecting] = useState(false);
  const connectingRef = useRef(false);

  const resolver =
    props.environmentResolver ?? closedProposalEnvironmentResolver;
  const reader = props.servicesReader ?? listConfigurationConnectors;
  const cloudSource =
    props.cloudSource !== undefined ? props.cloudSource : environmentCloud;
  const connect =
    props.connect !== undefined ? props.connect : registeredConnect;

  const environmentSubject = environmentSubjectOf(session);
  const environment = useProposalEnvironmentRead(
    session,
    props.dismissed,
    props.catalogueId,
    resolver,
  );
  const environmentId =
    environment.kind === "environment" ? environment.environmentId : null;
  const services = useProposalServicesRead(
    environmentId,
    cloudSource,
    viewerId,
    reader,
  );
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

  function onConnect(): void {
    if (
      connectDisabled ||
      connect === null ||
      environmentId === null ||
      connectingRef.current
    ) {
      return;
    }
    const target = { environmentId, catalogueId: props.catalogueId };
    connectingRef.current = true;
    setConnecting(true);
    void Promise.resolve(connect(target)).then(
      () => {
        connectingRef.current = false;
        setConnecting(false);
        void queryClient.invalidateQueries({
          queryKey: connectorProposalQueryKeys.services({
            environmentId: target.environmentId,
            viewerId,
          }),
        });
      },
      () => {
        connectingRef.current = false;
        setConnecting(false);
      },
    );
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
