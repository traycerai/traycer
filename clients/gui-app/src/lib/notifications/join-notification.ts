import type { QueryClient } from "@tanstack/react-query";
import { environmentPath } from "@traycer-clients/shared/environment/environment-cloud";
import {
  joinRequestListSchema,
  joinRequestSchema,
} from "@traycer/protocol/environment/operation-codecs";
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
import { moveSettingsTo } from "@/lib/settings-navigation";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";

export type JoinNotification =
  | HostNotificationEnvironmentJoinRequestedPayload
  | HostNotificationEnvironmentJoinAnsweredPayload;

function joinContext(identity: DirectoryIdentity, payload: JoinNotification) {
  if (
    identity.actingEnvironmentId ||
    !negotiated(identity, "scoped.environment.request")
  )
    return null;
  const owner = identity.directory.owners.find(
    (row) => row.owner.kind === "team" && row.owner.teamId === payload.teamId,
  );
  if (
    !owner?.seatId ||
    !useAuthStore
      .getState()
      .shareableTeams.some(
        (team) => team.teamId === payload.teamId && team.slug,
      )
  )
    return null;
  const entry = identity.directory.authorized.find(
    (row) =>
      row.owner.kind === "team" &&
      row.owner.teamId === payload.teamId &&
      row.environmentId === payload.environmentId,
  );
  if (entry && entry.directoryRevision !== owner.directoryRevision) return null;
  return { seatId: owner.seatId, capabilities: entry?.capabilities ?? [] };
}

async function matchesAnswer(
  auth: AuthService,
  identity: DirectoryIdentity,
  payload: HostNotificationEnvironmentJoinAnsweredPayload,
  seatId: string,
) {
  const answer = await scopedAuthn(auth.environmentCloud(), identity, {
    method: "scoped.environment.request",
    path:
      environmentPath(payload.environmentId) +
      "/requests/" +
      encodeURIComponent(payload.requestId),
    schema: joinRequestSchema,
  });
  return (
    answer.seatId === seatId &&
    answer.requestId === payload.requestId &&
    answer.environmentId === payload.environmentId &&
    answer.state === payload.state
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
  const context = joinContext(identity, payload);
  if (!context) return null;
  const { seatId, capabilities } = context;
  const readable = capabilities.includes("read");
  if (payload.kind === "environment_join_requested") {
    if (
      !readable ||
      !capabilities.includes("answerRequests") ||
      !capabilities.includes("readPeople") ||
      !negotiated(identity, "scoped.environment.members") ||
      !(await isPendingRequest(auth, identity, payload))
    )
      return null;
    return { identity, section: "members" as const, readable };
  }
  // A later request may have granted access since this one was declined.
  if (!readable && payload.state === "approved") return null;
  if (!(await matchesAnswer(auth, identity, payload, seatId))) return null;
  return { identity, section: "environments" as const, readable };
}

// The feed carries an address only. Never acknowledge a withdrawn request
// or use a previous viewer's roster after a sign-in change.
export async function openJoinNotification(
  auth: AuthService,
  query: QueryClient,
  payload: JoinNotification,
  current: () => boolean,
) {
  const { acts } = useSettingsEnvironmentPickStore.getState();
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
    acts !== useSettingsEnvironmentPickStore.getState().acts ||
    identity?.directory !== destination.identity.directory ||
    identity.scopedMethods !== destination.identity.scopedMethods ||
    identity.actingEnvironmentId !== destination.identity.actingEnvironmentId
  )
    return false;
  const { section, readable } = destination;
  const page = useEnvironmentsPageStore.getState();
  if (section === "environments") page.clearAfterSwitch();
  if (readable) {
    const pick = {
      kind: "team" as const,
      environmentId: payload.environmentId,
    };
    useSettingsEnvironmentPickStore.getState().setPick(pick);
    if (section === "environments") page.previewEnvironment(pick);
  }
  return new Promise<boolean>((resolve) => {
    const accepted = moveSettingsTo(section, {
      onShown: () => resolve(current() && viewer === currentViewerGeneration()),
      onRejected: () => resolve(false),
    });
    if (!accepted) resolve(false);
  });
}
