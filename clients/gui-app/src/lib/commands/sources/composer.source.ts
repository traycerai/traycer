/**
 * Composer-scoped commands. Visible only when a composer has
 * registered itself with the focused-composer-controls registry
 * (`kind === "landing"` or `"chat-tile"`). Items come in two
 * flavors:
 *
 *   - Sub-page entry rows ("Change provider…", "Select PC", and
 *     "Change model…" where the composer has no picker to open) - selecting pushes a cmdk page with the
 *     provider / model / device list. Item dispatch writes to the
 *     registered composer's setter.
 *   - Immediate row ("New bot") - visible only when `activeTabId !== null`.
 *     It opens the shared New Conversation modal; the modal composes the first prompt and creates the result on submit,
 *     which lands wherever the conversation tile-placement setting says.
 *
 * The "Select PC" row is landing-only (host is locked on existing
 * chats - final, not a v2 candidate).
 */
import {
  type HarnessOption,
  type ModelOption,
} from "@/components/home/data/landing-options";
import { COMPOSER_ROW_LABELS } from "@/lib/commands/composer-row-labels";
import { modelLabelForDisplay } from "@/lib/model-label";
import {
  useGuiHarnessCatalogForClientLine,
  type GuiHarnessCatalog,
} from "@/hooks/harnesses/use-gui-harness-catalog";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  isHarnessRowSignedOut,
  signedOutTerminalBesideSignedInProfile,
} from "@/lib/providers/provider-ambient-auth";
import {
  providerIdToGuiHarnessId,
  sortGuiHarnessesByProviderOrder,
} from "@/lib/provider-ordering";
import {
  hiddenModelProvidersForHarness,
  modelProviderHidden,
} from "@/lib/providers/provider-hidden-model-providers";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { resolveSubtreeHostClient } from "@/lib/host/binding-host-client";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useFocusedComposerEntry } from "@/hooks/command-palette/use-focused-composer-entry";
import { getFocusedComposerControls } from "@/lib/commands/composer-controls-registry";
import {
  getActiveModelPicker,
  getActiveModelPickerSummary,
  subscribeActiveModelPicker,
} from "@/lib/commands/active-model-picker-registry";
import type {
  CommandContext,
  CommandItem,
  CommandSubpage,
  ReactCommandSource,
} from "@/lib/commands/types";
import {
  hasActiveDraftsControl,
  subscribeActiveDraftsControl,
} from "@/lib/commands/active-drafts-control-registry";
import { openDrafts } from "@/lib/keybindings/dispatch";
import type { ChordString } from "@/lib/keybindings/chord";
import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import { useShownChord } from "@/stores/settings/keybinding-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useMemo, useSyncExternalStore } from "react";

function useComposerItems(ctx: CommandContext): ReadonlyArray<CommandItem> {
  const kind = ctx.focusedComposerKind;
  // Live binding so rebinding ⌃⌥M / Alt+Shift+M updates the palette's shortcut
  // column immediately.
  const modelPickerShortcut = useShownChord("composer.model-picker.toggle");
  const draftsShortcut = useShownChord("composer.drafts");
  // Cmd+S only opens the start-page control. Advertise that chord on the
  // palette row only while a control is registered; otherwise the row still
  // opens the avatar dialog, but showing the shortcut would lie.
  const draftsControlActive = useSyncExternalStore(
    subscribeActiveDraftsControl,
    hasActiveDraftsControl,
    hasActiveDraftsControl,
  );
  // Live snapshot of the active composer picker - the top-of-stack controller,
  // or null. The "Change model…" row dispatches `composer.model-picker.toggle`,
  // which no-ops on an empty stack (a locked/pending composer registers its
  // focused-composer controls, so `kind` is set, but not a picker), so the row
  // is gated on this being non-null. Snapshotting the controller itself rather
  // than a collapsed boolean also re-renders when the top controller is swapped
  // while the stack stays non-empty, keeping the row's selection summary fresh.
  // The registered controller is ref-stable (parked behind a ref in
  // `useRegisterActiveModelPicker`), so the snapshot stays referentially stable
  // while the same picker is on top and `useSyncExternalStore` won't loop.
  const activeModelPicker = useSyncExternalStore(
    subscribeActiveModelPicker,
    getActiveModelPicker,
    getActiveModelPicker,
  );
  const selectionSummary = useSyncExternalStore(
    subscribeActiveModelPicker,
    getActiveModelPickerSummary,
    getActiveModelPickerSummary,
  );

  // Provider/model leaves fetch live host data only when their sub-pages
  // render, so opening the top-level palette does not eagerly hit SDKs.

  return useMemo<ReadonlyArray<CommandItem>>(() => {
    const items: Array<CommandItem> = [
      buildDraftsItem(draftsControlActive ? draftsShortcut : null),
    ];
    if (kind === null) return items;
    if (activeModelPicker !== null) {
      items.push(
        buildChangeModelItem(modelPickerShortcut ?? null, selectionSummary),
      );
    } else {
      // A locked composer registers no picker to open, so its models come as a
      // list to pick from.
      items.push(buildSwitchModelItem());
    }
    items.push(buildSwitchProviderItem());
    if (
      kind === "chat-tile" &&
      ctx.activeEpicId !== null &&
      ctx.activeTabId !== null
    ) {
      const epicId = ctx.activeEpicId;
      const tabId = ctx.activeTabId;
      items.push(buildNewChatReplaceItem({ epicId, tabId }));
    }
    return items;
  }, [
    kind,
    ctx.activeEpicId,
    ctx.activeTabId,
    modelPickerShortcut,
    draftsShortcut,
    draftsControlActive,
    activeModelPicker,
    selectionSummary,
  ]);
}

export const composerSource: ReactCommandSource = {
  id: "composer",
  useItems: useComposerItems,
};

function buildDraftsItem(shortcut: ChordString | null): CommandItem {
  return {
    id: "composer:drafts",
    label: COMPOSER_ROW_LABELS["composer:drafts"],
    description: "Browse saved drafts.",
    keywords: ["drafts", "saved", "prompt"],
    group: "suggested",
    scope: "actions",
    shortcut,
    actionId: null,
    subpage: null,
    run: () => {
      openDrafts("palette");
    },
  };
}

// ---------------------------------------------------------------------------
// Change model (open the focused composer's picker popover)
// ---------------------------------------------------------------------------

// Opens the picker popover via the centrally-dispatched
// `composer.model-picker.toggle` action (so the palette and the shortcut stay in
// lockstep). The subtitle reflects the active composer's current selection,
// passed in from the snapshotted active picker so it tracks controller swaps.
function buildChangeModelItem(
  shortcut: ChordString | null,
  description: string | null,
): CommandItem {
  return {
    id: "composer:open-model-picker",
    label: COMPOSER_ROW_LABELS["composer:open-model-picker"],
    description,
    keywords: [
      "model",
      "change",
      "switch",
      "picker",
      "harness",
      "provider",
      "reasoning",
    ],
    group: "suggested",
    scope: "actions",
    shortcut,
    actionId: "composer.model-picker.toggle",
    subpage: null,
    // Never reached: `runCommandItem` routes `actionId` items through
    // `dispatchAction`, which toggles the active picker.
    run: () => undefined,
  };
}

// ---------------------------------------------------------------------------
// Entry items (sub-page pushers)
// ---------------------------------------------------------------------------

function buildSwitchProviderItem(): CommandItem {
  return {
    id: "composer:switch-provider",
    label: COMPOSER_ROW_LABELS["composer:switch-provider"],
    description: "For the message you are writing",
    keywords: ["provider", "switch", "change"],
    group: "suggested",
    scope: "actions",
    shortcut: null,
    actionId: null,
    run: () => undefined,
    subpage: PROVIDER_SUBPAGE,
  };
}

function buildSwitchModelItem(): CommandItem {
  return {
    id: "composer:switch-model",
    label: COMPOSER_ROW_LABELS["composer:switch-model"],
    description: "For the message you are writing",
    keywords: ["model", "switch", "change"],
    group: "suggested",
    scope: "actions",
    shortcut: null,
    actionId: null,
    run: () => undefined,
    subpage: MODEL_SUBPAGE,
  };
}

// ---------------------------------------------------------------------------
// New-conversation items (open the shared modal at a placement)
// ---------------------------------------------------------------------------

function openNewConversationModal(
  epicId: string,
  tabId: string,
  placement: ExplicitTilePlacement | null,
): void {
  // `hostId: null` names no host, the same as the Epic sidebar's own `+`: the
  // modal resolves this Epic's placement memory (its last created chat's
  // host, else the host the Epic is served from) and keeps the picker live.
  // These items act on the ACTIVE TILE's pane, but the tile's host is not
  // passed - a new agent is not required to live on the machine of the tile
  // it replaces, and naming one would freeze the picker.
  useNewConversationModalOpenStore
    .getState()
    .open({ epicId, tabId, placement, parentId: null, hostId: null });
}

function buildNewChatReplaceItem(args: {
  readonly epicId: string;
  readonly tabId: string;
}): CommandItem {
  const { epicId, tabId } = args;
  return {
    id: "composer:new-chat:replace",
    label: COMPOSER_ROW_LABELS["composer:new-chat:replace"],
    description:
      "Compose a new bot; it lands where the conversation tile-placement setting says.",
    keywords: ["new", "chat", "agent", "replace"],
    group: "suggested",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => openNewConversationModal(epicId, tabId, null),
  };
}

// ---------------------------------------------------------------------------
// Sub-pages
// ---------------------------------------------------------------------------

const PROVIDER_SUBPAGE: CommandSubpage = {
  id: "composer:provider",
  title: "Change provider",
  useItems: () => useProviderSubpageItems(),
};

const MODEL_SUBPAGE: CommandSubpage = {
  id: "composer:model",
  title: "Change model",
  useItems: () => useModelSubpageItems(),
};

/**
 * The catalog the composer subpages list: the FOCUSED composer's target
 * host's, because that is the store `switchHarness` / `selectModel` dispatch
 * into (`getFocusedComposerControls()` in the items' `run`) - a chat tab bound
 * to another host must be offered that host's providers/models, not the
 * app-wide default's. With no focused composer there is nothing to dispatch
 * into, so the default host's catalog is listed (harmless); with a focused
 * composer whose host client has not resolved, nothing is listed rather than
 * another host's.
 */
/** The focused composer's host client, or the app's default host without one. */
function useFocusedComposerClient(): HostClient<HostRpcRegistry> | null {
  const entry = useFocusedComposerEntry();
  const defaultBinding = useHostBinding();
  const defaultEffectiveHostId = useEffectiveHostId();
  const defaultClient = useMemo(
    () => resolveSubtreeHostClient(defaultBinding, defaultEffectiveHostId),
    [defaultBinding, defaultEffectiveHostId],
  );
  return entry === null ? defaultClient : entry.hostClient;
}

function useFocusedComposerCatalog(): GuiHarnessCatalog {
  const entry = useFocusedComposerEntry();
  const client = useFocusedComposerClient();
  // `"cached-only"`: opening a palette subpage must not cold-start every
  // provider on the focused composer's host. The subpages list what the host's
  // cache already holds: at least the focused composer's selected harness,
  // which its toolbar query warms on mount, growing as the user browses
  // providers in that picker. OpenCode's models are the focused chat's line,
  // the entries its toolbar warms.
  return useGuiHarnessCatalogForClientLine(
    client,
    null,
    entry === null ? null : entry.opencodeLine,
    {
      enabled: true,
      subscribed: true,
      modelsFetch: "cached-only",
      modelProfile: entry?.catalogSelection,
    },
  );
}

/**
 * Both subpages listed on `available` alone, which made them the last
 * auth-blind paths into the composer: `available` is a binary-resolution/CLI
 * probe that never consults auth, so a provider whose account is signed out
 * was offered here indistinguishably from a live one.
 *
 * The signed-out verdict is the row-carried `authStatus`, as the rail reads it.
 * On a host below `agent.gui.listHarnesses@7.1` the field is absent, the
 * predicate is false for every row, and both subpages look exactly as they do
 * today. Only the signed-in managed profile exception (see
 * {@link providerSignedOutInPalette}) reads `providers.list`.
 */
function providerOfferableInPalette(provider: HarnessOption): boolean {
  return provider.available;
}

/**
 * The row's `authStatus` is the provider's AMBIENT verdict
 * (`peekProviderAmbientAuthStatus`, keyed on the null-profile scope) and
 * nothing more, so it DEMOTES a row - it must never remove one.
 *
 * The send gate is the authority on what can actually run, and it applies the
 * ambient verdict only when the composer's `profileId === null`; a composer
 * pinned to a managed profile is judged on THAT profile's own auth. Filtering
 * these rows out therefore hid every provider and model command for a
 * configuration that runs turns perfectly well - a signed-out terminal account
 * beside a signed-in managed profile. The ambient verdict says nothing about
 * that managed profile, so leave the execution verdict to its send gate.
 *
 * The rail reads the same signal (`railHarnessDegraded`) and the same
 * exception: a provider with any enabled, signed-in managed profile beside the
 * signed-out Terminal login is neither badged nor demoted here, nor dimmed
 * there. Otherwise the rail dims the row and leaves it in place, because the
 * rail is a fixed strip of ⌘-digit positions
 * a user learns. This is a searched list with no positional memory to break,
 * so it may additionally group the unusable rows last.
 */
function providerSignedOutInPalette(
  provider: HarnessOption,
  profiles: ReadonlyArray<ProviderProfile>,
): boolean {
  return (
    isHarnessRowSignedOut(provider) &&
    !signedOutTerminalBesideSignedInProfile({
      profiles,
      ambientSignedOut: true,
    })
  );
}

/**
 * Signed-out providers sort last, keeping canonical provider order within each
 * group.
 *
 * Generic over the row so the caller keeps the catalog's own element type -
 * `HarnessOption` is the narrow shape the item builders read (`id`, `label`),
 * and collapsing to it here would drop `models`, which the model subpage
 * needs. Same reason `sortGuiHarnessesByProviderOrder` is generic.
 */
function paletteProviderOrder<T extends HarnessOption>(
  harnesses: ReadonlyArray<T>,
  providers: ReadonlyArray<ProviderCliState> | undefined,
): ReadonlyArray<T> {
  return sortGuiHarnessesByProviderOrder(
    harnesses.filter((provider) => providerOfferableInPalette(provider)),
  ).toSorted(
    (left, right) =>
      Number(
        providerSignedOutInPalette(left, profilesOfHarness(providers, left)),
      ) -
      Number(
        providerSignedOutInPalette(right, profilesOfHarness(providers, right)),
      ),
  );
}

/** The profile rows `providers.list` holds for a harness; none before it loads. */
function profilesOfHarness(
  providers: ReadonlyArray<ProviderCliState> | undefined,
  harness: HarnessOption,
): ReadonlyArray<ProviderProfile> {
  const state = providers?.find(
    (provider) => providerIdToGuiHarnessId(provider.providerId) === harness.id,
  );
  return state?.profiles ?? [];
}

function useProviderSubpageItems(): ReadonlyArray<CommandItem> {
  const catalog = useFocusedComposerCatalog();
  const selection = useFocusedComposerEntry()?.catalogSelection;
  const providers = useProvidersListForClient(useFocusedComposerClient(), {
    enabled: true,
    subscribed: true,
  }).data?.providers;
  return useMemo(
    () =>
      paletteProviderOrder(catalog.harnesses, providers).map((provider) => ({
        ...buildProviderItem(
          provider,
          profilesOfHarness(providers, provider),
          provider.id === selection?.harnessId
            ? selection.profileId
            : undefined,
        ),
        current: provider.id === selection?.harnessId,
      })),
    [catalog.harnesses, providers, selection],
  );
}

/**
 * Leaves out the models of every model provider hidden in Settings, as the
 * model picker does. Unlike the picker it keeps no exception for the focused
 * chat's own model: this is a list of models to switch TO, and the chat keeps
 * running on its model whether or not it is listed here.
 */
function useModelSubpageItems(): ReadonlyArray<CommandItem> {
  const catalog = useFocusedComposerCatalog();
  const selection = useFocusedComposerEntry()?.catalogSelection;
  const providers = useProvidersListForClient(useFocusedComposerClient(), {
    enabled: true,
    subscribed: true,
  }).data?.providers;
  return useMemo(
    () =>
      paletteProviderOrder(catalog.harnesses, providers).flatMap((provider) => {
        const hidden = hiddenModelProvidersForHarness(providers, provider.id);
        const profiles = profilesOfHarness(providers, provider);
        return provider.models
          .filter((model) => !modelProviderHidden(model, hidden))
          .map((model) => ({
            ...buildModelItem(provider, model, profiles),
            current:
              provider.id === selection?.harnessId &&
              model.slug === selection.modelSlug,
          }));
      }),
    [catalog.harnesses, providers, selection],
  );
}

/**
 * `statusBadge` on an ACTIONABLE row - the qualifier reading of that field, not
 * the non-actionable "reason" one. The row stays selectable on purpose: see
 * {@link providerSignedOutInPalette}.
 */
function signedOutBadge(
  provider: HarnessOption,
  profiles: ReadonlyArray<ProviderProfile>,
): { statusBadge?: string } {
  return providerSignedOutInPalette(provider, profiles)
    ? { statusBadge: "Signed out" }
    : {};
}

/**
 * The provider list also says who IS signed in, when the host states it. The
 * composer's own provider answers for the account it is on, which is what its
 * check marks; any other for an account it could run with.
 */
function providerSignInBadge(
  provider: HarnessOption,
  profiles: ReadonlyArray<ProviderProfile>,
  currentProfileId: string | null | undefined,
): { statusBadge?: string } {
  if (currentProfileId !== undefined) {
    const status =
      currentProfileId === null
        ? provider.authStatus
        : profiles.find((profile) => profile.profileId === currentProfileId)
            ?.auth.status;
    if (status === "authenticated") return { statusBadge: "Signed in" };
    return status === "unauthenticated" ? { statusBadge: "Signed out" } : {};
  }
  return provider.authStatus === "authenticated" ||
    signedOutTerminalBesideSignedInProfile({ profiles, ambientSignedOut: true })
    ? { statusBadge: "Signed in" }
    : signedOutBadge(provider, profiles);
}

function buildProviderItem(
  provider: HarnessOption,
  profiles: ReadonlyArray<ProviderProfile>,
  /** The account of the composer on this provider, `undefined` on another. */
  currentProfileId: string | null | undefined,
): CommandItem {
  return {
    id: `composer:provider:${provider.id}`,
    label: provider.label,
    description: null,
    keywords: [provider.label.toLowerCase()],
    group: "suggested",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    harnessId: provider.id,
    ...providerSignInBadge(provider, profiles, currentProfileId),
    run: () => {
      const entry = getFocusedComposerControls();
      if (entry === null) return;
      // Memory-aware harness switch: restore that harness's last model +
      // effort/tier (or its defaults). Replaces the old browse-only
      // `setSelection(firstModel…)`.
      entry.controls.switchHarness(provider.id);
    },
  };
}

function buildModelItem(
  provider: HarnessOption,
  model: ModelOption,
  profiles: ReadonlyArray<ProviderProfile>,
): CommandItem {
  return {
    id: `composer:model:${provider.id}:${model.slug}`,
    label: modelLabelForDisplay(model),
    description: provider.label,
    keywords: [model.label.toLowerCase(), provider.label.toLowerCase()],
    group: "suggested",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    harnessId: provider.id,
    ...signedOutBadge(provider, profiles),
    run: () => {
      const entry = getFocusedComposerControls();
      if (entry === null) return;
      // Memory-aware model pick: keep the slug, restore that pair's effort/tier
      // (or the model's defaults). Replaces the old bare `setSelection`.
      entry.controls.selectModel(provider.id, model.slug);
    },
  };
}
