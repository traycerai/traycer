import { useEffect, useSyncExternalStore } from "react";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import { useListActivity } from "@/components/home/composer/surface-activity-hooks";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { ProvidersReadModelRoutesRequest } from "@traycer/protocol/host/rate-limit";
import { modelResolvedModel } from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import { rateLimitModelSlugIsAlias } from "@traycer/protocol/host/rate-limit/semantics";
import type { ModelOption } from "@/components/home/data/landing-options";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useProvidersReadModelRoutesQuery } from "@/hooks/providers/use-providers-read-model-routes-query";
import type { HostRpcRegistry } from "@/lib/host";

/** The composer's selected model as it would run on `profile`. */
export type ModelForProfile = (profile: ProviderProfile) => ModelOption | null;

/**
 * A resolved model that names a first-party one, as the host requires of a
 * route: a gateway's own name says nothing about which of the plan's windows a
 * turn spends.
 */
const CLAUDE_FIRST_PARTY_MODEL = /^claude-[a-z0-9-]+(\[\d+[a-z]?\])?$/;

/** The model the selected profile's catalog row says an alias runs on. */
function catalogRoute(
  providerId: ProviderId | null,
  selectedModel: ModelOption | null,
): string | null {
  if (
    providerId !== "claude-code" ||
    selectedModel === null ||
    !rateLimitModelSlugIsAlias(selectedModel.slug)
  ) {
    return null;
  }
  const resolved = modelResolvedModel(selectedModel);
  return resolved !== null && CLAUDE_FIRST_PARTY_MODEL.test(resolved)
    ? resolved
    : null;
}

function hasFamilyScopedLimit(profile: ProviderProfile): boolean {
  return (
    profile.rateLimitLimitedScopes?.some((scope) => scope.family !== null) ??
    false
  );
}

function routeRequest(input: {
  readonly providerId: ProviderId | null;
  readonly profiles: ReadonlyArray<ProviderProfile>;
  readonly selectedModel: ModelOption | null;
  readonly workingDirectory: string | null;
}): ProvidersReadModelRoutesRequest | null {
  const { selectedModel, workingDirectory } = input;
  if (
    input.providerId !== "claude-code" ||
    selectedModel === null ||
    workingDirectory === null ||
    !rateLimitModelSlugIsAlias(selectedModel.slug)
  ) {
    return null;
  }
  // Only a family-scoped limit can stop gating once the route is known; a
  // shared window gates every model whatever the alias runs on.
  const profileIds = input.profiles
    .filter(hasFamilyScopedLimit)
    .map(profileCommitId)
    .toSorted((a, b) => (a ?? "").localeCompare(b ?? ""));
  if (profileIds.length === 0) return null;
  return {
    providerId: "claude-code",
    workingDirectory,
    modelSlug: selectedModel.slug,
    profileIds,
  };
}

/**
 * The aliases to ask this host's CLI handshakes about, or `null` for none.
 * Shared with `ChatComposerListReads`, which asks for a kept chat's composer.
 */
export function useModelRouteRequest(input: {
  readonly hostId: string | null;
  readonly providerId: ProviderId | null;
  readonly profiles: ReadonlyArray<ProviderProfile>;
  readonly selectedModel: ModelOption | null;
  readonly workingDirectory: string | null;
  readonly active: boolean;
}): ProvidersReadModelRoutesRequest | null {
  const supported = useHostSupportsMethod(
    input.hostId,
    "providers.readModelRoutes",
  );
  return input.active && supported ? routeRequest(input) : null;
}

/**
 * The composer's selected model as it would run on each profile in the folder
 * its next run starts the CLI in, or the checkout its new worktree is cut from.
 *
 * An alias such as `default` names no family, so every family-scoped limit
 * gates it. When the host holds a CLI handshake for exactly that profile and
 * folder, the alias is matched as the model it routes to there, until that
 * evidence expires on the host's clock - asking again does not extend it.
 *
 * Without live evidence (an older host, a folderless chat, a read still pending
 * or failed), the selected profile's alias is matched as the model its catalog
 * row resolves to, which the picker's label names. The catalog is read for that
 * profile and no folder, so a project's `env.ANTHROPIC_DEFAULT_MODEL` can move
 * the route past it. A folder whose last answer disagrees with the catalog
 * therefore keeps the alias as it is, erring toward showing the warning; so
 * does every other profile, whose catalog this is not.
 */
export function useProfileRoutedModels(input: {
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly providerId: ProviderId | null;
  readonly profiles: ReadonlyArray<ProviderProfile>;
  /** The selected profile, whose catalog `selectedModel` comes from. */
  readonly profileId: string | null;
  readonly selectedModel: ModelOption | null;
  readonly workingDirectory: string | null;
  readonly active: boolean;
}): ModelForProfile {
  const { selectedModel } = input;
  const presence = useSurfacePresence(input.active);
  const request = useModelRouteRequest(input);
  const query = useProvidersReadModelRoutesQuery({
    client: input.client,
    request,
    asks: useListActivity(input.active).enabled,
  });
  const { refetch } = query;
  const routes = request === null ? [] : (query.data?.routes ?? []);
  // A deadline snapshot stays stable between expiries, but judges a newly
  // selected cache entry immediately. A mount-time clock could revive an
  // already-expired route when the composer returns to that entry.
  const expiredThrough = useSyncExternalStore(
    (onExpiry) => {
      const now = Date.now();
      let nextExpiry: number | null = null;
      for (const route of routes) {
        if (route.resolvedModel === null || route.expiresAt <= now) continue;
        nextExpiry =
          nextExpiry === null
            ? route.expiresAt
            : Math.min(nextExpiry, route.expiresAt);
      }
      if (nextExpiry === null) return () => undefined;
      const timer = setTimeout(onExpiry, Math.max(0, nextExpiry - Date.now()));
      return () => clearTimeout(timer);
    },
    () => {
      const now = Date.now();
      let expired = 0;
      for (const route of routes) {
        if (route.resolvedModel !== null && route.expiresAt <= now) {
          expired = Math.max(expired, route.expiresAt);
        }
      }
      return expired;
    },
    () => Number.POSITIVE_INFINITY,
  );
  useEffect(() => {
    if (expiredThrough === 0) return;
    return presence.during(() => {
      void refetch({ cancelRefetch: false });
      return undefined;
    });
  }, [expiredThrough, presence, refetch]);
  const resolvedByProfile = new Map<string | null, string>();
  for (const route of routes) {
    if (route.resolvedModel === null || route.expiresAt <= expiredThrough)
      continue;
    resolvedByProfile.set(route.profileId, route.resolvedModel);
  }
  const fromCatalog = catalogRoute(input.providerId, selectedModel);
  const reported = routes.find(
    (route) => route.profileId === input.profileId,
  )?.reportedModel;
  if (
    fromCatalog !== null &&
    (reported === undefined || reported === fromCatalog)
  ) {
    resolvedByProfile.set(input.profileId, fromCatalog);
  }
  return (profile) => {
    if (selectedModel === null) return null;
    const resolvedModel = resolvedByProfile.get(profileCommitId(profile));
    return resolvedModel === undefined
      ? selectedModel
      : { ...selectedModel, slug: resolvedModel, label: resolvedModel };
  };
}
