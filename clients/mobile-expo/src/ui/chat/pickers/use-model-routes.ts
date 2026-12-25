import { useQuery } from "@tanstack/react-query";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { ProvidersReadModelRoutesRequest } from "@traycer/protocol/host/rate-limit";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { runDirectoryFromWorktreeBindingAndIntent } from "@/hooks/composer/use-workspace-mention-roots";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { RATE_LIMIT_USAGE_RESPONSE_TIMEOUT_MS } from "@/lib/rate-limits/rate-limit-timing";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { resolvePrimaryPath } from "@/lib/worktree/resolve-primary-path";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useScreenActive } from "../../shell/stack";
import { useChatState } from "../segments/cards/session";
import { call, hostOf, type Remote } from "./catalog";
import type { RunTarget } from "./engine";
import {
  type ModelForProfile,
  type ModelRoute,
  routedModels,
  routeRequest,
} from "./model-routes";
import type { Run } from "./run";

const NO_ROUTES: readonly ModelRoute[] = [];
const NO_PROFILES: ProvidersReadModelRoutesRequest = {
  providerId: "claude-code",
  workingDirectory: "-",
  modelSlug: "-",
  profileIds: [],
};

async function readRoutes(
  remote: Remote,
  request: ProvidersReadModelRoutesRequest,
  signal: AbortSignal,
): Promise<readonly ModelRoute[]> {
  const asked = Date.now();
  const { routes } = await call(remote, "providers.readModelRoutes", request, {
    signal,
    timeout: RATE_LIMIT_USAGE_RESPONSE_TIMEOUT_MS,
    needs: null,
  });
  const now = Date.now();
  return routes.map(({ profileId, resolvedModel, validForMs }) => {
    const expiresAt = asked + validForMs;
    return {
      profileId,
      // An answer already over is no answer, so it asks for no other one.
      resolvedModel: expiresAt > now ? resolvedModel : null,
      reportedModel:
        resolvedModel !== null || validForMs > 0 ? resolvedModel : undefined,
      expiresAt,
    };
  });
}

/** When the routes that are over by now ended, again as each one ends. */
function useExpiredThrough(routes: readonly ModelRoute[]): number {
  const watch = useCallback(
    (changed: () => void) => {
      const now = Date.now();
      const ends = routes.flatMap(({ resolvedModel, expiresAt }) =>
        resolvedModel !== null && expiresAt > now ? [expiresAt] : [],
      );
      if (ends.length === 0) return () => undefined;
      const timer = setTimeout(changed, Math.min(...ends) - now);
      return () => clearTimeout(timer);
    },
    [routes],
  );
  return useSyncExternalStore(watch, () => {
    const now = Date.now();
    return routes.reduce(
      (latest, { resolvedModel, expiresAt }) =>
        resolvedModel !== null && expiresAt <= now
          ? Math.max(latest, expiresAt)
          : latest,
      0,
    );
  });
}

/**
 * The folder the next run starts in, or the checkout its new worktree is cut
 * from. Null when the phone can't know it.
 */
function useRunFolder(target: RunTarget, hostId: string | null): string | null {
  const { kind } = target;
  const chat = kind === "chat" ? target : null;
  const session =
    chat === null || hostId === null
      ? null
      : (getChatSessionRegistry().peek(chat.epicId, chat.chatId, hostId) ??
        null);
  const binding = useChatState(session, (state) => state.worktreeBinding, null);
  const draftId = kind === "new" ? target.draftKey : null;
  const workspace = useLandingDraftStore((state) =>
    draftId === null
      ? null
      : (state.drafts.find(({ id }) => id === draftId)?.workspace ?? null),
  );
  const stagingKey = worktreeStagingKeyString(
    chat === null
      ? { surface: "landing", hostId, draftId }
      : {
          surface: "owner",
          hostId,
          epicId: chat.epicId,
          ownerKind: "chat",
          ownerId: chat.chatId,
        },
  );
  const staged = useWorktreeIntentStagingStore(
    (state) => state.intentByKey[stagingKey] ?? null,
  );
  if (chat !== null)
    return runDirectoryFromWorktreeBindingAndIntent(binding, staged);
  if (workspace === null) return null;
  const primary = resolvePrimaryPath(workspace.folders, workspace.primaryPath);
  const entry = staged?.entries.find((row) => row.workspacePath === primary);
  return entry?.kind === "import" ? entry.worktreePath : primary;
}

/**
 * The picked model as each account would run it. An alias such as `default`
 * names no model family, so only the CLI of that account knows which family's
 * limit it spends.
 */
export function useModelRoutes(
  run: Run,
  providerId: ProviderId | null,
  profiles: readonly ProviderProfile[],
): ModelForProfile {
  const remote = useStore(run.scope, (scope) => scope.remote);
  const target = useStore(run.scope, (scope) => scope.target);
  const awaitsSandbox = useStore(run.scope, (scope) => scope.awaitsSandbox);
  const profileId = useStore(run.store, ({ selection }) => selection.profileId);
  const model = useStore(run.store, (state) => state.selectedModel);
  const active = useScreenActive();
  const folder = useRunFolder(target, remote?.hostId ?? null);
  const served =
    remote !== null &&
    remote.unaryVersion("providers.readModelRoutes") !== null;
  // An answer can start an agent on the computer, and one account has no other
  // to switch to.
  const request =
    served && !awaitsSandbox && profiles.length > 1
      ? routeRequest(providerId, profiles, model, folder)
      : null;
  const { data, refetch } = useQuery(
    {
      queryKey: hostQueryKeys.method(
        hostOf(remote),
        "providers.readModelRoutes",
        request ?? NO_PROFILES,
      ),
      queryFn: ({ signal }) =>
        remote === null || request === null
          ? NO_ROUTES
          : readRoutes(remote, request, signal),
      enabled: request !== null && active,
      staleTime: 0,
    },
    queryClient,
  );
  const routes = request === null ? NO_ROUTES : (data ?? NO_ROUTES);
  const expiredThrough = useExpiredThrough(routes);
  useEffect(() => {
    if (expiredThrough > 0 && active) void refetch({ cancelRefetch: false });
  }, [expiredThrough, active, refetch]);
  return useMemo(
    () =>
      routedModels({ providerId, profileId, model, routes, expiredThrough }),
    [providerId, profileId, model, routes, expiredThrough],
  );
}
