import { createContext, use, useLayoutEffect, useMemo } from "react";
import {
  modelDisplayLabel,
  type HarnessModelSelection,
  type ModelOption,
} from "@/components/home/data/landing-options";
import { whenIdle } from "@/lib/when-idle";
import { saveChatModelLabel } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";

interface PickSeed {
  readonly harnessId: string;
  readonly model: string;
  readonly profileId: string | null;
}
interface Scope {
  readonly current: PickSeed | null;
  readonly stillAuthorized: () => boolean;
  readonly tabId: string;
  readonly instanceId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly viewer: string;
  readonly owner: string;
  readonly harnessId: string;
  readonly profileId: string | null;
  readonly slug: string;
  readonly key: string;
  readonly saved: EpicArtifactRef["modelLabel"];
}
export const ChatModelContext = createContext<Scope | null>(null);

export function useChatModelScope(input: {
  readonly node: {
    readonly id: string;
    readonly instanceId: string;
    readonly modelLabel?: EpicArtifactRef["modelLabel"];
    readonly ownerUserId?: string;
  };
  readonly tabId: string;
  readonly epicId: string;
  readonly hostId: string;
  readonly viewer: string | null;
  readonly owner: string | null;
  readonly authorized: boolean;
  readonly stillAuthorized: () => boolean;
  readonly settings: PickSeed | null;
  readonly current?: PickSeed | null;
}): Scope | null {
  const {
    node,
    tabId,
    epicId,
    hostId,
    viewer,
    owner,
    authorized,
    stillAuthorized,
    settings,
    current = null,
  } = input;
  return useMemo(() => {
    if (
      !authorized ||
      !viewer ||
      !owner ||
      (node.ownerUserId !== undefined && node.ownerUserId !== owner)
    )
      return null;
    const {
      harnessId,
      profileId,
      model: slug,
    } = settings ?? { harnessId: "", profileId: null, model: "" };
    // Only the original computer's own catalog may name a saved model.
    const key = JSON.stringify([
      viewer,
      owner,
      epicId,
      tabId,
      node.instanceId,
      node.id,
      hostId,
      hostId,
      harnessId,
      profileId,
      slug,
    ]);
    return {
      key,
      viewer,
      owner,
      hostId,
      tabId,
      instanceId: node.instanceId,
      chatId: node.id,
      harnessId,
      profileId,
      slug,
      stillAuthorized,
      current,
      saved: node.modelLabel,
    };
  }, [
    node,
    tabId,
    epicId,
    hostId,
    viewer,
    owner,
    authorized,
    stillAuthorized,
    settings,
    current,
  ]);
}

/** The picker may normalize a choice or heal an alias. Neither is evidence
 * for the name of the saved slug. The hint never joins the model list. */
interface ModelLabelInput {
  readonly target: string;
  readonly placeholder: boolean;
  readonly edited: boolean;
  readonly selection: HarnessModelSelection;
  readonly raw: HarnessModelSelection;
  readonly catalog:
    | { readonly harnessId: string; readonly models: readonly ModelOption[] }
    | undefined;
}
export function useSavedModelName(input: ModelLabelInput): string {
  const scope = use(ChatModelContext);
  const { target, selection, raw, catalog } = input;
  const exact =
    scope !== null &&
    scope.slug !== "" &&
    scope.hostId === target &&
    [selection, raw].every(
      (pick) =>
        pick.harnessId === scope.harnessId &&
        pick.modelSlug === scope.slug &&
        pick.profileId === scope.profileId,
    );
  const answered =
    exact && !input.placeholder && catalog?.harnessId === scope.harnessId;
  const row = answered
    ? catalog.models.find(
        (m) => m.harnessId === scope.harnessId && m.slug === scope.slug,
      )
    : undefined;
  const name = row && modelDisplayLabel(row);
  const saved =
    scope && scope.saved?.key === scope.key ? scope.saved.label : undefined;
  useLayoutEffect(() => {
    if (
      !scope ||
      !name ||
      name === saved ||
      name.length > 256 ||
      scope.key.length > 4096
    )
      return;
    // A selection, session or permission change cancels the old answer before
    // idle. The write also requires the very same tile in the same tab.
    return whenIdle(() => {
      if (
        useAuthStore.getState().profile?.userId === scope.viewer &&
        scope.stillAuthorized()
      )
        saveChatModelLabel(scope, { key: scope.key, label: name });
    });
  }, [scope, name, saved]);
  if (exact) {
    // Once the selected harness has answered, let the picker handle a
    // missing model just as it does for an ordinary chat.
    if (answered) return name ?? "";
    return saved || scope.slug;
  }
  return editedSlug(scope, input);
}

function editedSlug(scope: Scope | null, input: ModelLabelInput): string {
  const { target, selection, raw, catalog } = input;
  if (
    scope?.hostId === target &&
    (input.edited || matchesRetained(scope.current, raw)) &&
    !catalog &&
    raw.harnessId === selection.harnessId &&
    raw.profileId === selection.profileId &&
    raw.modelSlug === selection.modelSlug
  )
    return raw.modelSlug;
  return "";
}

function matchesRetained(
  seed: PickSeed | null,
  pick: HarnessModelSelection,
): boolean {
  return (
    seed !== null &&
    seed.model === pick.modelSlug &&
    seed.harnessId === pick.harnessId &&
    seed.profileId === pick.profileId
  );
}
