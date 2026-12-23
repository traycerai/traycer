import {
  readableModelMatch,
  resolveModelBySlug,
} from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { toSelectablePermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import {
  advertisedServiceTierOption,
  findReasoningLabel,
  modelDisplayLabel,
  type ModelOption,
  type PermissionMode,
  type ProviderId,
} from "@/components/home/data/landing-options";
import {
  profileAccentDotInput,
  profileCommitId,
  type ProfileAccentDotInput,
} from "@/components/providers/provider-profile-model";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";

/**
 * The resolved run-settings header shown atop the chat hover card. Every field
 * is already display-ready: labels are resolved against the live GUI harness
 * catalog with a raw-slug fallback, so the view never needs the catalog again.
 */
export interface OwnerSettingsHeaderView {
  readonly harnessId: ProviderId;
  readonly harnessName: string;
  readonly modelLabel: string | null;
  readonly reasoningLabel: string | null;
  readonly serviceTierLabel: string | null;
  /** Corner badge for the harness mark, NOT a text segment: the profile name
   *  used to ride at the end of the line, where a long label ("Anthropic work
   *  account") wrapped the row onto a second line and pushed the permission
   *  mode - the one value here with a safety consequence - out of first sight.
   *  Same `AccentDot` projection the composer's model-picker trigger uses, so
   *  the same profile reads as the same mark on both surfaces. */
  readonly profileAccentDot: ProfileAccentDotInput | null;
  /** The mode the chat runs as (a removed mode runs as Auto), not a
   *  pre-resolved label: the header needs BOTH the label and the mode's icon,
   *  and `findPermissionOption` is the single source of truth for that pair
   *  (`landing-options`). */
  readonly permissionMode: PermissionMode;
}

export interface OwnerSettingsHeaderInput {
  /** The chat's persisted run settings. */
  readonly settings: ChatRunSettings;
  /** Live GUI harness catalog entries - the dynamic label source. Empty while
   *  the catalog is cold or the host is unreachable, which drives the
   *  raw-slug fallback. */
  readonly harnesses: ReadonlyArray<GuiHarnessCatalogEntry>;
  /** The chat harness's OWN profiles - not every provider's, flattened. The
   *  accent dot is gated on this list crossing the 2-profile mark, and that
   *  gate only means "this provider has more than one account" if the list is
   *  scoped to the provider in question. */
  readonly profiles: ReadonlyArray<ProviderProfile>;
}

/**
 * Resolves the hover-card settings header from already-local data: the chat's
 * persisted `settings` plus the dynamic harness catalog.
 */
export function deriveOwnerSettingsHeader(
  input: OwnerSettingsHeaderInput,
): OwnerSettingsHeaderView {
  const { settings } = input;
  const harnessId = settings.harnessId;
  const entry = findHarnessEntry(input.harnesses, harnessId);
  const model = findModel(entry, settings.model);
  return {
    harnessId,
    harnessName: entry?.label ?? harnessId,
    modelLabel: model === null ? settings.model : modelDisplayLabel(model),
    reasoningLabel: resolveReasoningLabel(settings.reasoningEffort, model),
    serviceTierLabel:
      settings.serviceTier === null || settings.serviceTier.trim().length === 0
        ? null
        : (advertisedServiceTierOption(settings.serviceTier, model)?.label ??
          settings.serviceTier),
    profileAccentDot: resolveProfileAccentDot(
      settings.profileId,
      input.profiles,
    ),
    permissionMode: toSelectablePermissionMode(settings.permissionMode),
  };
}

function findHarnessEntry(
  harnesses: ReadonlyArray<GuiHarnessCatalogEntry>,
  harnessId: ProviderId,
): GuiHarnessCatalogEntry | null {
  return harnesses.find((harness) => harness.id === harnessId) ?? null;
}

// Read-only: the row supplies labels for its model, reasoning and service
// tier; an ambiguous alias match is fine here (see `readableModelMatch`).
function findModel(
  entry: GuiHarnessCatalogEntry | null,
  slug: string,
): ModelOption | null {
  if (entry === null) return null;
  return readableModelMatch(resolveModelBySlug(entry.models, slug));
}

// `findReasoningLabel` falls back to the raw level when the model (or its
// options) is missing, so an unresolved effort still reads as its persisted
// slug rather than disappearing. An empty/absent effort omits the row.
function resolveReasoningLabel(
  reasoningEffort: string | null,
  model: ModelOption | null,
): string | null {
  if (reasoningEffort === null || reasoningEffort.trim().length === 0) {
    return null;
  }
  return findReasoningLabel(
    reasoningEffort,
    model?.supportedReasoningEfforts ?? [],
  );
}

// What the worktree owner's dot declines to show:
//
//   - Fewer than 2 profiles shows no dot. A dot that is always present signals
//     nothing; it earns its pixels only once the provider actually has more
//     than one account to be confused between.
//   - `null` here is AMBIENT, not "no profile" - it matches the ambient row via
//     `profileCommitId`, so a chat running on the Terminal account gets its own
//     mark rather than silently reading as an unconfigured one.
//   - An id matching nothing (cold provider cache, host unreachable, deleted
//     profile) omits the badge rather than guessing a color from an opaque id.
export function resolveProfileAccentDot(
  profileId: string | null,
  profiles: ReadonlyArray<ProviderProfile>,
): ProfileAccentDotInput | null {
  if (profiles.length < 2) return null;
  const profile =
    profiles.find((candidate) => profileCommitId(candidate) === profileId) ??
    null;
  return profile === null ? null : profileAccentDotInput(profile);
}
