import type {
  ChatFallbackListTargetsResponse,
  FallbackTargetSkip,
} from "@traycer/protocol/host/chat-fallback";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { tierRungSkipReasonSchema } from "@traycer/protocol/host/fallback-policy";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import {
  advertisedServiceTierOption,
  type ModelOption,
  modelDisplayLabel,
  normalizeReasoningForModel,
} from "@/components/home/data/landing-options";
import {
  profileCommitId,
  removedProfilesForProvider,
  resolvedProfileRow,
} from "@/components/providers/provider-profile-model";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import type {
  ComposerToolbarState,
  ComposerToolbarValues,
} from "@/stores/composer/composer-toolbar-store";

export type Targets = ChatFallbackListTargetsResponse;
/** What the person has picked in the chooser so far. */
export type Picked = Pick<
  ComposerToolbarState,
  "selection" | "reasoning" | "selectedModel"
>;

export function sameRun(a: ChatRunSettings, b: ChatRunSettings): boolean {
  return (
    a.harnessId === b.harnessId &&
    a.model === b.model &&
    a.permissionMode === b.permissionMode &&
    a.reasoningEffort === b.reasoningEffort &&
    a.serviceTier === b.serviceTier &&
    a.agentMode === b.agentMode &&
    a.profileId === b.profileId &&
    a.ultracode === b.ultracode
  );
}

/** The run that failed, as the list names it. The list predates Ultracode. */
export function failedRun(
  targets: Targets | undefined,
  known: ChatRunSettings,
): ChatRunSettings {
  const listed = targets?.failedTuple ?? null;
  return listed === null
    ? known
    : {
        ...listed,
        ultracode: listed.harnessId === "claude" && known.ultracode,
      };
}

function outOfUsage(skip: FallbackTargetSkip | null): boolean {
  return (
    tierRungSkipReasonSchema.safeParse(skip?.reason).data === "rate-limited"
  );
}

/** Where the chooser opens: the recommended account, else the failed run. */
export function startingRun(
  targets: Targets | undefined,
  failed: ChatRunSettings,
): ChatRunSettings {
  const account =
    targets?.outcome === "listed"
      ? targets.profileTargets.find(
          (target) =>
            target.recommended && target.selectable && !outOfUsage(target.skip),
        )
      : undefined;
  return account === undefined
    ? failed
    : { ...failed, profileId: account.profileId };
}

/** The computer's own version of this pick, when it listed one. */
function listedRun(
  { selection, reasoning, selectedModel }: Picked,
  targets: Targets | undefined,
) {
  return targets?.modelTargets.find(
    ({ target }) =>
      target !== null &&
      target.harnessId === selection.harnessId &&
      target.model === selection.modelSlug &&
      target.profileId === selection.profileId &&
      (target.reasoningEffort ??
        normalizeReasoningForModel("", selectedModel, "model-default")) ===
        reasoning,
  )?.target;
}

/**
 * What Switch sends: the pick, with the failed run's own permissions, and its
 * speed only where the picked model offers it. `null` while the model is not
 * known yet.
 */
export function chosenRun(
  picked: Picked,
  targets: Targets | undefined,
  failed: ChatRunSettings,
): ChatRunSettings | null {
  const { selection, reasoning, selectedModel } = picked;
  if (selection.modelSlug.length === 0) return null;
  return {
    ...(listedRun(picked, targets) ?? {
      ...failed,
      harnessId: selection.harnessId,
      model: selection.modelSlug,
      profileId: selection.profileId,
      reasoningEffort: reasoning.length === 0 ? null : reasoning,
    }),
    serviceTier:
      advertisedServiceTierOption(failed.serviceTier ?? "", selectedModel)
        ?.id ?? null,
    ultracode: selection.harnessId === "claude" && failed.ultracode,
  };
}

/** Whether the pick goes anywhere the failed run was not. */
export function leavesFailedRun(
  { selection }: Picked,
  effort: ComposerToolbarValues["reasoning"],
  failed: ChatRunSettings,
  providers: ProvidersListResponse | undefined,
): boolean {
  return (
    selection.harnessId !== failed.harnessId ||
    selection.modelSlug !== failed.model ||
    !sameAccount(failed, selection.profileId, providers) ||
    effort !== (failed.reasoningEffort ?? "")
  );
}

/** Two ids can name one account, after its rows were folded together. */
function sameAccount(
  { harnessId, profileId }: ChatRunSettings,
  picked: string | null,
  list: ProvidersListResponse | undefined,
): boolean {
  if (picked === profileId) return true;
  const providerId = providerCliIdForHarness(harnessId);
  const profiles = list?.providers.find(
    (provider) => provider.providerId === providerId,
  )?.profiles;
  if (profiles === undefined) return false;
  const removed = removedProfilesForProvider(list, providerId);
  const from = resolvedProfileRow(profiles, removed, profileId);
  const to = resolvedProfileRow(profiles, removed, picked);
  return (
    from !== null &&
    to !== null &&
    profileCommitId(from) === profileCommitId(to)
  );
}

/** Says that the failed run's speed does not come along. */
export function lostSpeed(
  failed: ChatRunSettings,
  /** The model the failed run used, when its list is known. */
  failedModel: ModelOption | null,
  { selectedModel }: Picked,
  chosen: ChatRunSettings,
): string | null {
  const speed = failed.serviceTier?.trim() ?? "";
  if (speed.length === 0 || chosen.serviceTier === speed) return null;
  const name = advertisedServiceTierOption(speed, failedModel)?.label ?? speed;
  return selectedModel === null
    ? `Couldn't confirm ${name} on ${chosen.model}. No Speed tier is selected.`
    : `${name} isn't available on ${modelDisplayLabel(selectedModel)}. No Speed tier is selected.`;
}
