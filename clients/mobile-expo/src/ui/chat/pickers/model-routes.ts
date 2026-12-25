import { modelResolvedModel } from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { ProvidersReadModelRoutesRequest } from "@traycer/protocol/host/rate-limit";
import { rateLimitModelSlugIsAlias } from "@traycer/protocol/host/rate-limit/semantics";
import type { ModelOption } from "@/components/home/data/landing-options";
import { profileCommitId } from "@/components/providers/provider-profile-model";

/** The picked model as it would run on one account. */
export type ModelForProfile = (profile: ProviderProfile) => ModelOption | null;

/** What one account's CLI said an alias runs on in the run's folder. */
export interface ModelRoute {
  readonly profileId: string | null;
  /** Null when it named no model of the provider's own. */
  readonly resolvedModel: string | null;
  /** The same, expired or not. Undefined when the CLI was never asked. */
  readonly reportedModel: string | null | undefined;
  readonly expiresAt: number;
}

/**
 * Asks only about accounts with a limit on one model family: a limit every
 * model shares counts whatever the alias runs on.
 */
export function routeRequest(
  providerId: ProviderId | null,
  profiles: readonly ProviderProfile[],
  model: ModelOption | null,
  folder: string | null,
): ProvidersReadModelRoutesRequest | null {
  if (
    providerId !== "claude-code" ||
    model === null ||
    folder === null ||
    !rateLimitModelSlugIsAlias(model.slug)
  )
    return null;
  const profileIds = profiles
    .filter((profile) =>
      profile.rateLimitLimitedScopes?.some(({ family }) => family !== null),
    )
    .map(profileCommitId)
    .toSorted((a, b) => (a ?? "").localeCompare(b ?? ""));
  return profileIds.length === 0
    ? null
    : {
        providerId: "claude-code",
        workingDirectory: folder,
        modelSlug: model.slug,
        profileIds,
      };
}

const firstPartyClaude = /^claude-[a-z0-9-]+(\[\d+[a-z]?\])?$/;

/**
 * The model each account runs an alias on. Without an answer from its CLI, the
 * picked account falls back to what its own model list says, unless the folder
 * last answered otherwise.
 */
export function routedModels({
  providerId,
  profileId,
  model,
  routes,
  expiredThrough,
}: {
  readonly providerId: ProviderId | null;
  readonly profileId: string | null;
  readonly model: ModelOption | null;
  readonly routes: readonly ModelRoute[];
  /** Routes that ended by then count for nothing. */
  readonly expiredThrough: number;
}): ModelForProfile {
  if (
    providerId !== "claude-code" ||
    model === null ||
    !rateLimitModelSlugIsAlias(model.slug)
  )
    return () => model;
  const slugs = new Map<string | null, string>();
  for (const route of routes)
    if (route.resolvedModel !== null && route.expiresAt > expiredThrough)
      slugs.set(route.profileId, route.resolvedModel);
  const listed = modelResolvedModel(model);
  const reported = routes.find(
    (route) => route.profileId === profileId,
  )?.reportedModel;
  if (
    listed !== null &&
    firstPartyClaude.test(listed) &&
    (reported === undefined || reported === listed)
  )
    slugs.set(profileId, listed);
  return (profile) => {
    const slug = slugs.get(profileCommitId(profile));
    return slug === undefined ? model : { ...model, slug, label: slug };
  };
}
