import { createContext, use, useLayoutEffect, useMemo } from "react";
import {
  modelDisplayLabel,
  type HarnessModelSelection,
  type ModelOption,
} from "@/components/home/data/landing-options";
import { whenIdle } from "@/lib/when-idle";
import { saveChatModelLabel } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  parseChatModelLook,
  sameChatModelLook,
  type ChatModelLook,
} from "@/stores/epics/canvas/tile-schema/chat-model-look";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { ProfileAccentDotInput } from "@/components/providers/provider-profile-model";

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
export interface ModelLookInput {
  readonly target: string;
  readonly placeholder: boolean;
  readonly edited: boolean;
  readonly selection: HarnessModelSelection;
  readonly raw: HarnessModelSelection;
  readonly catalog:
    | { readonly harnessId: string; readonly models: readonly ModelOption[] }
    | undefined;
  /** The pick's account, and whether the providers have answered for it. */
  readonly account: ProfileAccentDotInput | null;
  readonly accountAnswered: boolean;
}

/** How the chip draws a chat's own pick before the lists have it. */
export interface SavedModelLook {
  readonly name: string;
  readonly model: ModelOption | null;
  /** The model's list is still to answer for the chat's own pick. */
  readonly waiting: boolean;
  readonly account: ProfileAccentDotInput | null;
}

export function useSavedModelLook(input: ModelLookInput): SavedModelLook {
  const scope = use(ChatModelContext);
  const { catalog, account, accountAnswered } = input;
  const exact = isOwnPick(scope, input);
  const answered =
    exact && !input.placeholder && catalog?.harnessId === scope?.harnessId;
  const row = answered
    ? catalog?.models.find(
        (m) => m.harnessId === scope?.harnessId && m.slug === scope.slug,
      )
    : undefined;
  const saved = useMemo(() => savedLookOf(scope), [scope]);
  const shownAccount = accountAnswered ? account : (saved?.account ?? null);
  useLayoutEffect(() => {
    if (!scope || !exact) return;
    const look = lookToKeep(scope, {
      label: answered ? row && modelDisplayLabel(row) : saved?.label,
      model: answered ? row : saved?.model,
      account: shownAccount ?? undefined,
    });
    if (sameChatModelLook(saved, look)) return;
    // A selection, session or permission change cancels the old answer before
    // idle. The write also requires the very same tile in the same tab.
    return whenIdle(() => {
      if (
        useAuthStore.getState().profile?.userId === scope.viewer &&
        scope.stillAuthorized()
      )
        saveChatModelLabel(scope, look);
    });
  }, [scope, exact, answered, row, saved, shownAccount]);
  if (!exact)
    return {
      name: editedSlug(scope, input),
      model: null,
      waiting: false,
      account,
    };
  // Once the selected harness has answered, let the picker handle a
  // missing model just as it does for an ordinary chat.
  return answered
    ? {
        name: row === undefined ? "" : modelDisplayLabel(row),
        model: row ?? null,
        waiting: false,
        account: shownAccount,
      }
    : { ...waitingLook(scope, saved), account: shownAccount };
}

function waitingLook(
  scope: Scope | null,
  saved: ChatModelLook | undefined,
): Omit<SavedModelLook, "account"> {
  return {
    name: saved?.label ?? scope?.slug ?? "",
    model: saved?.model ?? null,
    waiting: true,
  };
}

function isOwnPick(scope: Scope | null, input: ModelLookInput): boolean {
  return (
    scope !== null &&
    scope.slug !== "" &&
    scope.hostId === input.target &&
    [input.selection, input.raw].every(
      (pick) =>
        pick.harnessId === scope.harnessId &&
        pick.modelSlug === scope.slug &&
        pick.profileId === scope.profileId,
    )
  );
}

/** What the lists answered, or the tab kept, before it is cut down to a look. */
type LookParts = Omit<ChatModelLook, "key" | "model"> & {
  readonly model?: ModelOption;
};

/** Each part as its own list last had it. A `null` profile is whichever account
 * the computer is signed in to by then, so no account is kept for it. */
function lookToKeep(
  { key, profileId }: Scope,
  { account, ...named }: LookParts,
): ChatModelLook | undefined {
  const parts = {
    ...named,
    account: profileId === null ? undefined : account,
  };
  const known = Object.entries(parts).filter(([, part]) => part !== undefined);
  return known.length === 0
    ? undefined
    : (parseChatModelLook({ key, ...Object.fromEntries(known) }) ?? undefined);
}

function savedLookOf(scope: Scope | null): ChatModelLook | undefined {
  const saved = scope?.saved;
  if (!scope || saved?.key !== scope.key) return undefined;
  const { model } = saved;
  return lookToKeep(scope, {
    ...saved,
    model:
      model?.harnessId === scope.harnessId && model.slug === scope.slug
        ? model
        : undefined,
  });
}

function editedSlug(scope: Scope | null, input: ModelLookInput): string {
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
