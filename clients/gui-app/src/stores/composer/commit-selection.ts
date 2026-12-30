import type { ProviderId } from "@/components/home/data/landing-options";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { CHAT_SETTINGS_OVERRIDE_MASK_KEYS } from "@traycer/protocol/host/epic/unary-schemas";
import {
  applyAccountWrite,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import {
  settingsFromDerived,
  showsAnotherPick,
  withoutDefaultAccount,
  pickMemoryHost,
  type ComposerToolbarState,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";

/**
 * The single memory-aware commit funnel behind every `(harness, model)` change.
 * Reads the per-provider / per-(provider, model) memory, then drives the toolbar
 * store's combined `applyComposerSelection` so the switch restores what was last
 * used for that harness - model, thinking effort, and service tier - falling
 * back to the model's own defaults (the `""` no-carry lever) when there is no
 * history.
 *
 * - `modelSlug === null` is a provider SWITCH: resolve the provider's last
 *   model and that pair's effort/tier (`resolveHarnessSwitch`).
 * - a concrete `modelSlug` is an explicit model PICK: keep the slug, restore
 *   only that pair's effort/tier (`resolveModelSelection`).
 *
 * Shared by the picker (rail click / ⌘-digit / model row) and the registered
 * command-palette controls so every surface funnels through identical logic.
 * Reads the memory store imperatively (`getState()`); it is not a hook.
 */
export function commitSelection(
  store: ComposerToolbarStore,
  harnessId: ProviderId,
  modelSlug: string | null,
  profileId: string | null | undefined,
): void {
  // The composer's target host keys every memory read/write below - the
  // toolbar store carries it in its catalog scope, so the picker and the
  // palette funnel through the identical host without threading it.
  const state = store.getState();
  const hostId = state.catalog.hostId;
  // Committing the account already shown chooses none: a default account stays a default.
  const accountChanged =
    harnessId !== state.selection.harnessId ||
    profileId !== state.selection.profileId;
  // A provider-only switch in a new composer supplies no account choice.
  if (profileId === undefined) state.setAccountChosen(false);
  else if (accountChanged) state.setAccountChosen(true);
  const committedProfileId =
    accountChanged || harnessId !== state.values.selection.harnessId
      ? (profileId ?? null)
      : state.values.selection.profileId;
  const memory = useComposerHarnessMemoryStore.getState();
  // Profile memory is independent of model memory. Record the explicit choice
  // immediately so header usage previews can follow it even while the target
  // harness's model catalog is still resolving (and before a settings emit).
  if (
    !state.catalog.defaultsSignedOutAccount ||
    store.getState().accountChosen
  ) {
    memory.recordProfileSelection(
      pickMemoryHost(state),
      harnessId,
      committedProfileId,
    );
  }
  const resolved =
    modelSlug === null
      ? memory.resolveHarnessSwitch(hostId, harnessId)
      : {
          modelSlug,
          ...memory.resolveModelSelection(hostId, harnessId, modelSlug),
        };
  store.getState().applyComposerSelection({
    selection: {
      harnessId,
      profileId: committedProfileId,
      modelSlug: resolved.modelSlug,
    },
    reasoning: resolved.reasoningEffort ?? "",
    serviceTier: resolved.serviceTier ?? "",
  });
  if (!state.onExplicitPick && !state.onModelPick) return;
  const lifetime = captureAccountWriteLifetime();
  // A model pick also restores the pair's effort and tier. Compare the
  // committed tuple, not the clicked row or a later catalog refresh.
  const before = settingsBeforePick(state);
  const record = () => {
    const committed = store.getState();
    const after = buildChatRunSettings(committed);
    if (after.harnessId !== harnessId) return;
    committed.onExplicitPick?.({
      ...changedSettings(before, after),
      ...(modelSlug === null ? { harnessId } : { model: modelSlug }),
    });
    if (committed.pendingSettingsEmit) return;
    applyAccountWrite(lifetime, () =>
      committed.onModelPick?.(
        withoutDefaultAccount(settingsFromDerived(committed), committed),
      ),
    );
  };
  record();
  // A provider with no remembered model gets its concrete slug only when
  // its own catalog arrives. Complete this pick, never a later one.
  const pending = store.getState();
  if (pending.pendingSettingsEmit) {
    const unsubscribe = store.subscribe((next) => {
      if (
        next.pendingSettingsEmit &&
        next.values.selection === pending.values.selection &&
        (next.onExplicitPick ?? next.onModelPick)
      )
        return;
      unsubscribe();
      if (
        !next.pendingSettingsEmit &&
        next.seedKey === pending.seedKey &&
        next.values.selection.harnessId === harnessId &&
        next.values.selection.profileId === committedProfileId
      )
        record();
    });
  }
}

/**
 * The settings a pick is made over: the person's own, not those of an agent
 * or model shown in place of theirs. A pick on that one changes to it.
 */
function settingsBeforePick(state: ComposerToolbarState): ChatRunSettings {
  return buildChatRunSettings(showsAnotherPick(state) ? state.values : state);
}

function changedSettings(
  before: ChatRunSettings,
  after: ChatRunSettings,
): Partial<ChatRunSettings> {
  return Object.fromEntries(
    CHAT_SETTINGS_OVERRIDE_MASK_KEYS.filter(
      (key) => before[key] !== after[key],
    ).map((key) => [key, after[key]]),
  );
}

/**
 * Commits a profile-only change for the currently selected harness. Unlike
 * `commitSelection`, this path deliberately does not consult the destination
 * provider's model/effort memory: switching credentials must not discard
 * model, reasoning, or service-tier choices the user already configured.
 *
 * Shared by the model picker's profile dropdown and the chat rate-limit
 * banner, so both profile-switch surfaces preserve the same composer state.
 * The account is the person's pick (`recordAccountPick`): a later list
 * correction of the seed's account does not replace it.
 */
export function commitProfileSelection(
  store: ComposerToolbarStore,
  profileId: string | null,
): void {
  const state = store.getState();
  const before = settingsBeforePick(state);
  applyProfileSelection(store, profileId);
  const after = buildChatRunSettings(store.getState());
  state.onExplicitPick?.({
    // An account picked on an agent or model shown in place of the person's
    // own picks that one too.
    ...(showsAnotherPick(state) && changedSettings(before, after)),
    profileId,
  });
  store.getState().recordAccountPick();
  if (pickMemoryHost(state) !== null) {
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick(state.selection.harnessId, profileId);
  }
}

function applyProfileSelection(
  store: ComposerToolbarStore,
  profileId: string | null,
): void {
  // Preserve the selection when the automatic account default runs.
  store.getState().setAccountChosen(true);
  const state = store.getState();
  const selection = { ...state.selection, profileId };
  useComposerHarnessMemoryStore
    .getState()
    .recordProfileSelection(
      pickMemoryHost(state),
      selection.harnessId,
      profileId,
    );
  state.setSelection(selection);
}
