import type {
  SettingStatusRequest,
  SettingPreviewRequest,
  SettingCommitRequest,
  ConnectorSetup,
  ConnectorCallback,
  ConnectorScopeChange,
  ConnectorRetire,
} from "@traycer/protocol/environment/environment-settings";
import type {
  EnvironmentCreate,
  EnvironmentCreateDraft,
  EnvironmentDelete,
  EnvironmentRename,
  DiscoveryAction,
  EnvironmentAcceptRequest,
  EnvironmentInviteRequest,
  RequestAnswer,
  RosterChange,
  RosterConfirmation,
  StatusRequest,
} from "@traycer/protocol/environment/environment-operations";
import type { z } from "zod";
import {
  dispatchScoped,
  type ScopedMethod,
} from "@traycer/protocol/environment/compatibility";
import type { DirectoryPage } from "@traycer/protocol/environment/directory";
import {
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
  parseSettings,
  sendSettings,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  useAuthStore,
  type AuthContextMetadata,
} from "@/stores/auth/auth-store";

export type DirectoryIdentity = AuthContextMetadata & {
  readonly directory: DirectoryPage;
};

export function scopedIdentity(
  metadata: AuthContextMetadata | null,
): DirectoryIdentity | null {
  if (
    !metadata?.directory ||
    metadata.directoryIncomplete ||
    metadata.directory.nextCursor !== null
  )
    return null;
  return { ...metadata, directory: metadata.directory };
}

export function negotiated(
  identity: DirectoryIdentity,
  method: ScopedMethod,
): boolean {
  return (
    dispatchScoped(
      method,
      identity.scopedMethods ?? new Map(),
      method,
      () => true,
    ) === true
  );
}

export function operationIdentity(
  identity: DirectoryIdentity,
  owner: DirectoryPage["owners"][number],
) {
  return {
    operationId: crypto.randomUUID(),
    fingerprint: crypto.randomUUID(),
    actor: {
      personId: identity.userId,
      actingAs: identity.actingEnvironmentId ?? null,
      seatId: owner.seatId,
    },
  };
}

function requireCurrent(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
): void {
  const state = useAuthStore.getState();
  if (
    !cloud.onOriginSignIn() ||
    state.status !== "signed-in" ||
    state.contextMetadata?.userId !== identity.userId ||
    state.contextMetadata.actingEnvironmentId !==
      identity.actingEnvironmentId ||
    state.contextMetadata.directoryIncomplete ||
    state.contextMetadata.scopedMethods !== identity.scopedMethods ||
    state.contextMetadata.directory !== identity.directory
  ) {
    throw new EnvironmentCloudError(
      "no_response",
      NEEDS_CONNECTION_MESSAGE.settings,
    );
  }
}

export type PeopleReadMethod =
  | "scoped.directory.history"
  | "scoped.environment.previewDelete"
  | "scoped.directory.discovery"
  | "scoped.environment.members"
  | "scoped.environment.invite"
  | "scoped.environment.accept"
  | "scoped.environment.request";
export type PeopleCommand =
  | { method: "scoped.environment.rename"; payload: EnvironmentRename }
  | { method: "scoped.environment.delete"; payload: EnvironmentDelete }
  | { method: "scoped.environment.members"; payload: RosterConfirmation }
  | {
      method: "scoped.environment.request";
      payload:
        | RequestAnswer
        | Exclude<DiscoveryAction, { kind: "setSpendLimit" }>;
    }
  | { method: "scoped.environment.invite"; payload: EnvironmentInviteRequest };

export async function scopedAuthn<T>(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  request: {
    path: string;
    schema: z.ZodType<T>;
  } & (
    | {
        method:
          | "scoped.item.list"
          | "scoped.connector.inventory"
          | "scoped.profile.link";
        payload?: never;
      }
    | { method: "scoped.item.preview"; payload: SettingPreviewRequest }
    | { method: "scoped.item.commit"; payload: SettingCommitRequest }
    | { method: "scoped.item.status"; payload: SettingStatusRequest }
    | { method: "scoped.connector.setup"; payload: ConnectorSetup }
    | { method: "scoped.connector.callback"; payload: ConnectorCallback }
    | {
        method: "scoped.connector.changeScope" | "scoped.connector.retire";
        payload: ConnectorScopeChange | ConnectorRetire;
      }
    | {
        method: "scoped.profile.link";
        dispatchId: string;
        payload: { expectedBindingVersion: number | null };
      }
    | PeopleCommand
    | { method: "scoped.environment.previewMembers"; payload: RosterChange }
    | { method: "scoped.environment.accept"; payload: EnvironmentAcceptRequest }
    | {
        method:
          | "scoped.environment.counts"
          | "scoped.host.directory"
          | "scoped.credit.usage"
          | PeopleReadMethod;
        payload?: never;
      }
    | {
        method: "scoped.environment.previewCreate";
        payload: EnvironmentCreateDraft;
      }
    | { method: "scoped.environment.create"; payload: EnvironmentCreate }
    | {
        method: "scoped.credit.policy";
        payload: Extract<DiscoveryAction, { kind: "setSpendLimit" }>;
      }
    | { method: "scoped.operation.status"; payload: StatusRequest }
  ),
): Promise<T> {
  requireCurrent(cloud, identity);
  const { method, path, schema, payload } = request;
  let operationId: string = method;
  if ("dispatchId" in request) operationId = request.dispatchId;
  else if (payload && "change" in payload)
    operationId = payload.change.operationId;
  else if (payload && "operation" in payload)
    operationId = payload.operation.operationId;
  else if (payload && "operationId" in payload)
    operationId = payload.operationId;
  const sent = dispatchScoped(
    method,
    identity.scopedMethods ?? new Map(),
    operationId,
    () => sendSettings(cloud, payload ? "POST" : "GET", path, payload ?? null),
  );
  if ("kind" in sent)
    throw new EnvironmentCloudError("refused", SETTINGS_REFUSED_MESSAGE);
  const response = await sent;
  requireCurrent(cloud, identity);
  return parseSettings(response, schema);
}

export const countsKey = (userId: string) =>
  ["environment-counts", userId] as const;
export const peopleKey = (userId: string) =>
  ["environment-people", userId] as const;
