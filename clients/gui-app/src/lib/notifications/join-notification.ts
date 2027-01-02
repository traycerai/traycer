import type { QueryClient } from "@tanstack/react-query";
import { environmentPath } from "@traycer-clients/shared/environment/environment-cloud";
import { joinRequestListSchema } from "@traycer/protocol/environment/operation-codecs";
import type {
  HostNotificationEnvironmentJoinAnsweredPayload,
  HostNotificationEnvironmentJoinRequestedPayload,
} from "@traycer/protocol/host/notifications/contracts";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  negotiated,
  type DirectoryIdentity,
  scopedAuthn,
  peopleKey,
  scopedIdentity,
} from "@/hooks/environment/scoped-authn";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { navigateToSettingsSection } from "@/lib/settings-navigation";

export type JoinNotification =
  | HostNotificationEnvironmentJoinRequestedPayload
  | HostNotificationEnvironmentJoinAnsweredPayload;

function canOpenHome(
  identity: DirectoryIdentity,
  payload: JoinNotification,
  revision: string,
) {
  const owner = identity.directory.owners.find(
    (row) => row.owner.kind === "team" && row.owner.teamId === payload.teamId,
  );
  return Boolean(
    owner?.seatId &&
    owner.directoryRevision === revision &&
    useAuthStore
      .getState()
      .shareableTeams.some(
        (team) => team.teamId === payload.teamId && team.slug,
      ),
  );
}

function mayReviewRequests(
  identity: DirectoryIdentity,
  capabilities: readonly string[],
) {
  return (
    !identity.actingEnvironmentId &&
    capabilities.includes("answerRequests") &&
    capabilities.includes("readPeople") &&
    negotiated(identity, "scoped.environment.members") &&
    negotiated(identity, "scoped.environment.request")
  );
}

async function isPendingRequest(
  auth: AuthService,
  identity: DirectoryIdentity,
  payload: HostNotificationEnvironmentJoinRequestedPayload,
) {
  const requests = await scopedAuthn(auth.environmentCloud(), identity, {
    method: "scoped.environment.request",
    path: environmentPath(payload.environmentId) + "/requests",
    schema: joinRequestListSchema,
  });
  return requests.some(
    (row) =>
      row.requestId === payload.requestId &&
      row.environmentId === payload.environmentId &&
      row.state === "pending",
  );
}

async function readDestination(
  auth: AuthService,
  payload: JoinNotification,
  userId: string,
) {
  const fresh = await auth.revalidateCurrentContextAfterInvalidation();
  if (fresh?.kind !== "valid" || fresh.user.user.id !== userId) return null;
  const identity = scopedIdentity(useAuthStore.getState().contextMetadata);
  if (!identity || identity.userId !== userId) return null;
  const entry = identity.directory.authorized.find(
    (row) =>
      row.owner.kind === "team" &&
      row.owner.teamId === payload.teamId &&
      row.environmentId === payload.environmentId,
  );
  if (
    payload.kind === "environment_join_answered" &&
    payload.state === "declined"
  )
    return { identity, openMembers: false };
  if (
    !entry?.capabilities.includes("read") ||
    !canOpenHome(identity, payload, entry.directoryRevision)
  )
    return null;
  if (payload.kind === "environment_join_requested") {
    if (!mayReviewRequests(identity, entry.capabilities)) return null;
    if (!(await isPendingRequest(auth, identity, payload))) return null;
  }
  return {
    identity,
    openMembers: payload.kind === "environment_join_requested",
  };
}

// The feed carries an address only. Never acknowledge a withdrawn request
// or use a previous viewer's roster after a sign-in change.
export async function openJoinNotification(
  auth: AuthService,
  query: QueryClient,
  payload: JoinNotification,
  current: () => boolean,
) {
  const viewer = currentViewerGeneration();
  const userId = signedInUserId(useAuthStore.getState());
  if (!userId) return false;
  const destination = await readDestination(auth, payload, userId);
  if (!destination || !current()) return false;
  await query.invalidateQueries({ queryKey: peopleKey(userId) });
  const state = useAuthStore.getState();
  const identity = scopedIdentity(state.contextMetadata);
  if (
    !current() ||
    viewer !== currentViewerGeneration() ||
    userId !== signedInUserId(state) ||
    !getSystemTabModalApi() ||
    identity?.directory !== destination.identity.directory ||
    identity.scopedMethods !== destination.identity.scopedMethods ||
    identity.actingEnvironmentId !== destination.identity.actingEnvironmentId
  )
    return false;
  if (
    payload.kind === "environment_join_answered" &&
    payload.state === "declined"
  ) {
    return navigateToSettingsSection("environments");
  }
  useSettingsEnvironmentPickStore
    .getState()
    .setPick({ kind: "team", environmentId: payload.environmentId });
  return navigateToSettingsSection(
    destination.openMembers ? "members" : "environments",
  );
}
