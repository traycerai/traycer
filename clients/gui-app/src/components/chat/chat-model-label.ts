import {
  useComputerLook,
  rememberComputerLook,
  type LastSignIn,
} from "./computer-model-look";
import { computerModelLookKey } from "@/lib/persist/keys";
import {
  catalogOpencodeLineParam,
  useChatOpencodeLine,
} from "@/hooks/harnesses/chat-opencode-line-context";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import {
  findSelectedModel,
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
  readonly personalComputer: boolean;
  readonly online: boolean;
  readonly dismissed: boolean;
  readonly dismissLastSignIn: () => void;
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
  readonly personalComputer: boolean;
  readonly online: boolean;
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
    personalComputer,
    online,
    current = null,
  } = input;
  // The tile outlives both the picker and the transition to the live snapshot.
  const [dismissed, setDismissed] = useState(false);
  const dismissLastSignIn = useCallback(() => setDismissed(true), []);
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
      personalComputer,
      online,
      dismissed,
      dismissLastSignIn,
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
    personalComputer,
    online,
    dismissed,
    dismissLastSignIn,
  ]);
}

/** `raw` is the pick the message box holds, `selection` what it shows for it:
 * another model where the list no longer has that one, another provider where
 * that one can't run. */
export interface ModelLookInput {
  readonly target: string;
  readonly placeholder: boolean;
  readonly edited: boolean;
  readonly selection: HarnessModelSelection;
  readonly raw: HarnessModelSelection;
  readonly catalog:
    | { readonly harnessId: string; readonly models: readonly ModelOption[] }
    | undefined;
  /** The shown pick's account, and whether the providers have answered for it. */
  readonly account: ProfileAccentDotInput | null;
  readonly accountAnswered: boolean;
  readonly accountPending: boolean;
  readonly accountFailed: boolean;
  readonly accountAt: number;
  readonly catalogAt: number;
  readonly requester: string | null;
}

/** How the chip draws a chat's own pick before the lists have it. */
export interface SavedModelLook {
  readonly lastSignIn?: LastSignIn | null;
  readonly name: string;
  readonly model: ModelOption | null;
  /** The model's list is still to answer for the chat's own pick. */
  readonly waiting: boolean;
  readonly account: ProfileAccentDotInput | null;
}

function useComputerKey(own: Scope | null, input: ModelLookInput) {
  const line = useChatOpencodeLine();
  return own?.personalComputer &&
    own.viewer === own.owner &&
    own.viewer === input.requester &&
    showsAccount(input)
    ? computerModelLookKey(
        own.viewer,
        own.hostId,
        JSON.stringify([
          own.harnessId,
          own.profileId,
          catalogOpencodeLineParam(input.raw.harnessId, line),
        ]),
      )
    : null;
}

function usePreviousLook(
  own: Scope | null,
  input: ModelLookInput,
  answer: {
    readonly row: ModelOption | null;
    readonly answered: boolean;
    readonly heard: boolean;
    readonly saved: ChatModelLook | undefined;
  },
  account: ProfileAccentDotInput | null,
) {
  const { answered, row, heard } = answer;
  const key = useComputerKey(own, input);
  const {
    accountPending,
    accountFailed,
    accountAnswered,
    accountAt,
    catalogAt,
  } = input;
  const showLastSignIn =
    own?.profileId === null &&
    own.online &&
    !own.dismissed &&
    !accountFailed &&
    accountPending &&
    !accountAnswered &&
    !input.edited;
  const previous = useComputerLook(
    showLastSignIn || (!answered && !answer.saved?.label) ? key : null,
  );
  const lastSignIn = showLastSignIn ? (previous?.mark ?? null) : null;
  useEffect(() => {
    if (
      !own ||
      key === null ||
      useAuthStore.getState().profile?.userId !== own.viewer ||
      !own.stillAuthorized()
    )
      return;
    const nameTime = heard ? catalogAt : 0;
    const markTime =
      own.profileId === null && accountAnswered && !accountFailed
        ? accountAt
        : 0;
    if (nameTime || markTime)
      rememberComputerLook(key, {
        slug: own.slug,
        label: row && modelDisplayLabel(row),
        catalogAt: nameTime,
        account,
        accountAt: markTime,
      });
  }, [
    own,
    key,
    account,
    row,
    heard,
    catalogAt,
    accountAnswered,
    accountFailed,
    accountAt,
  ]);
  useLayoutEffect(() => {
    if (accountFailed && own?.profileId === null && !own.dismissed)
      own.dismissLastSignIn();
  }, [own, accountFailed]);
  return { lastSignIn, previous };
}

export function useSavedModelLook(input: ModelLookInput): SavedModelLook {
  const scope = use(ChatModelContext);
  const own = holdsOwnPick(scope, input) ? scope : null;
  const saved = useMemo(() => savedLookOf(own), [own]);
  const answer = modelAnswer(own, input);
  const { answered, row, heard } = answer;
  const { shown: account, kept: keptAccount } = accountOf(own, input, saved);
  const { lastSignIn, previous } = usePreviousLook(
    own,
    input,
    { ...answer, saved },
    account,
  );
  useLayoutEffect(() => {
    if (own === null) return;
    const look = lookToKeep(own, {
      label: heard ? row && modelDisplayLabel(row) : saved?.label,
      model: heard ? row : saved?.model,
      account: keptAccount,
    });
    if (sameChatModelLook(saved, look)) return;
    // A pick, session or permission change cancels the old answer before
    // idle. The write also requires the very same tile in the same tab.
    return whenIdle(() => {
      if (
        useAuthStore.getState().profile?.userId === own.viewer &&
        own.stillAuthorized()
      )
        saveChatModelLabel(own, look);
    });
  }, [own, heard, row, saved, keptAccount]);
  if (own === null || !showsPick(input))
    return {
      name: editedSlug(scope, input),
      model: null,
      waiting: false,
      account,
    };
  if (!answered)
    return {
      lastSignIn,
      name:
        saved?.label ??
        previous?.names.find((entry) => entry.slug === own.slug)?.label ??
        own.slug,
      model: saved?.model ?? null,
      waiting: true,
      account,
    };
  // Once the selected harness has answered, let the picker handle a
  // missing model just as it does for an ordinary chat.
  return {
    lastSignIn,
    name: row === null ? "" : modelDisplayLabel(row),
    model: row,
    waiting: false,
    account,
  };
}

/** The message box still holds the chat's own pick, on its own computer. */
function holdsOwnPick(
  scope: Scope | null,
  { target, raw }: ModelLookInput,
): boolean {
  return (
    scope !== null &&
    scope.slug !== "" &&
    scope.hostId === target &&
    raw.harnessId === scope.harnessId &&
    raw.modelSlug === scope.slug &&
    raw.profileId === scope.profileId
  );
}

function showsAccount({ selection, raw }: ModelLookInput): boolean {
  return (
    selection.harnessId === raw.harnessId &&
    selection.profileId === raw.profileId
  );
}

function showsPick(input: ModelLookInput): boolean {
  return (
    showsAccount(input) && input.selection.modelSlug === input.raw.modelSlug
  );
}

/** What the list of the pick's own account says of it. It isn't `heard` on the
 * pick while it lists no model at all. */
function modelAnswer(own: Scope | null, input: ModelLookInput) {
  const { catalog, placeholder, raw } = input;
  const models =
    own !== null &&
    showsAccount(input) &&
    !placeholder &&
    catalog?.harnessId === own.harnessId
      ? catalog.models
      : null;
  const row = models && findSelectedModel(models, raw);
  return { answered: models !== null, row, heard: !!models?.length };
}

/** The account to draw, and the one to keep: never another pick's. */
function accountOf(
  own: Scope | null,
  input: ModelLookInput,
  saved: ChatModelLook | undefined,
) {
  if (own === null || !showsAccount(input))
    return { shown: input.account, kept: saved?.account };
  const shown = input.accountAnswered
    ? input.account
    : (saved?.account ?? null);
  return { shown, kept: shown };
}

/** What the lists answered, or the tab kept, before it is cut down to a look. */
interface LookParts {
  readonly label: string | null | undefined;
  readonly model: ModelOption | null | undefined;
  readonly account: ProfileAccentDotInput | null | undefined;
}

/** Each part as its own list last had it. The row is kept under the chat's own
 * id of the model. A `null` profile is whichever account the computer is signed
 * in to by then, so no account is kept for it. */
function lookToKeep(
  { key, slug, profileId }: Scope,
  { label, model, account }: LookParts,
): ChatModelLook | undefined {
  const look = {
    ...(label && { label }),
    ...(model && { model: { ...model, slug } }),
    ...(account && profileId !== null && { account }),
  };
  return Object.keys(look).length === 0
    ? undefined
    : (parseChatModelLook({ key, ...look }) ?? undefined);
}

function savedLookOf(scope: Scope | null): ChatModelLook | undefined {
  const saved = scope?.saved;
  if (!scope || saved?.key !== scope.key) return undefined;
  const { label, model, account } = saved;
  const own = model?.harnessId === scope.harnessId && model.slug === scope.slug;
  return lookToKeep(scope, { label, model: own ? model : null, account });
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
