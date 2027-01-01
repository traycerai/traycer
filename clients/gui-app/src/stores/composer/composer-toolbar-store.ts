import type { NewBotPack } from "@/components/providers/provider-pack-readiness";
import {
  applyAccountWrite,
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  modelMatchIsCovered,
  modelsForHarness,
  resolveModelBySlug,
} from "@traycer/protocol/host/agent/gui/model-slug-resolution";

import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  findDefaultModel,
  findSelectedModel,
  modelDisplayLabel,
  autoModeOfferableHere,
  normalizePermissionMode,
  normalizeReasoningForModel,
  type ReasoningFallback,
  normalizeServiceTierForModel,
  type HarnessModelSelection,
  type HarnessOption,
  type ModelOption,
  type PermissionMode,
  type ProviderId,
  type ReasoningLevel,
  type ServiceTier,
} from "@/components/home/data/landing-options";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import type { AccountOnList } from "@/lib/composer/resolve-seeded-profile-id";
import { sortGuiHarnessesByProviderOrder } from "@/lib/provider-ordering";
import type { TraycerAccounts } from "@/lib/traycer-accounts/traycer-accounts";
import { isHarnessRowSignedOut } from "@/lib/providers/provider-ambient-auth";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";

/**
 * Per-composer toolbar state (model/permission/reasoning/tier).
 *
 * One store instance is created per composer surface (held in `useState`,
 * mirroring `createComposerPickerStore`), so toggling model / provider /
 * reasoning for one chat never leaks into another. Toolbar leaves subscribe
 * to the derived slices they render; submit paths read `store.getState()` -
 * the sanctioned escape hatch - so the host composer component does not
 * re-render on toolbar changes at all.
 *
 * The store keeps two layers:
 *
 * - `values`: the RAW sticky values exactly as seeded/user-picked. They are
 *   never clamped, so a preference survives a harness/model round-trip.
 * - derived top-level fields (`selection`, `permission`, `reasoning`,
 *   `selectedModel`, `supportedPermissionModes`, ...): the resolved values
 *   the UI shows and the emit path sends. Recomputed by every action from
 *   `values` + `catalog`, with reference-preservation so unchanged slices
 *   don't wake subscribers.
 *
 * Catalog data (harness availability + the selected harness's models) is
 * TanStack Query state pushed in via `setCatalog` by
 * `useComposerToolbarStore`; this store never fetches.
 *
 * Every store is created for a `ComposerToolbarPurpose`, fixed for its life.
 */
export interface ComposerToolbarValues {
  readonly permission: PermissionMode;
  readonly selection: HarnessModelSelection;
  readonly reasoning: ReasoningLevel;
  readonly serviceTier: ServiceTier;
  readonly ultracode: boolean;
}

export interface ComposerToolbarCatalog {
  /**
   * The host this composer runs turns on - the same host the catalog below
   * was fetched from. It keys every harness-memory read/write
   * (`commitSelection` and the recording `onSettingsChange` wrapper read it
   * from the store), so remembered provider/model/reasoning state stays
   * per-host. `null` while the target host is still resolving: memory writes
   * are dropped rather than attributed to the wrong host.
   */
  readonly hostId: string | null;
  /**
   * Whether the chat this composer sends on has negotiated a `chat.subscribe`
   * line that can CARRY `permissionMode: "auto"` (`@1.13`), or `null` when no
   * chat session is in scope - the landing composer, and Settings' judge
   * picker, neither of which has one.
   *
   * A HOST fact pushed in like the rest of this record, but it is NOT readable
   * from the negotiated-manifest registry the way `hostId`'s catalog line is:
   * `chat.subscribe` is a stream method and that registry only ever holds
   * unary ones. It has to arrive from a live session. See
   * `autoModeOfferableHere`.
   */
  readonly chatLineCarriesAutoMode: boolean | null;
  /** The owning surface's negotiated stream or create line carries the request. */
  readonly ultracodeCarried: boolean;
  /** `undefined` while the harness list is loading / the surface is inactive. */
  readonly harnesses: ReadonlyArray<HarnessOption> | undefined;
  /**
   * Harness the `models` list was fetched for. The models query is keyed on
   * the derived harness id, so during a harness switch a stale push must not
   * resolve a model slug for the wrong harness - derivation ignores `models`
   * unless this matches the effective selection's harness.
   */
  readonly modelsHarnessId: ProviderId;
  /** Account whose models these are; never normalize against another account. */
  readonly modelsProfileId: string | null;
  readonly models: ReadonlyArray<ModelOption>;
  /**
   * Whether the models query for `modelsHarnessId` has RESOLVED (as opposed to
   * still loading). Sourced from the query's own load state - never inferred
   * from `models.length` - so "loaded empty" is distinguishable from "loading":
   * a remembered slug is held verbatim for display while the catalog loads, and
   * only resolved to a fallback (or confirmed) once the catalog is proven
   * loaded. During a cross-harness switch the new harness's query is pending
   * until its own models land, so this is `false` for that window.
   */
  readonly modelsLoaded: boolean;
  /** Discovery settled without any catalog for this account. */
  readonly modelsFailed: boolean;
  readonly guestModelsAnswered?: boolean;
  readonly newBotPack?: NewBotPack | null;
  readonly waitingForPack?: boolean;
  readonly newBotRetry?: boolean;
  /**
   * The person's pick is presented and sent as it is, never swapped for the
   * first runnable harness: either the send goes to a sandbox that is staged
   * or resting, so this catalog is not its destination's, or the picked
   * agent is downloading on this host and the pack gate holds Send until it is
   * installed. A stage arriving keeps the pick shown at that moment, a
   * reroute or a healed model included (`shownPickValues`).
   */
  readonly keepsUnavailablePick: boolean;
  readonly defaultsSignedOutAccount?: boolean;
  /**
   * The accounts a Traycer turn can be paid from where the send runs. Absent on
   * a surface that starts no chat.
   */
  readonly traycerAccounts?: TraycerAccounts;
}

interface ComposerToolbarDerived {
  /** Resolved selection: availability-rerouted harness + concrete model slug
   *  (empty only while the catalog is still resolving). A `"setting"` store
   *  reroutes nothing and holds its non-empty slug; see
   *  `ComposerToolbarPurpose`. */
  readonly selection: HarnessModelSelection;
  readonly selectedModel: ModelOption | null;
  /** Raw permission clamped to what the selected harness honors - the single
   *  clamp site for picker display AND emitted settings. */
  readonly permission: PermissionMode;
  readonly reasoning: ReasoningLevel;
  readonly serviceTier: ServiceTier;
  /** Saved chat intent, independent of model eligibility. */
  readonly ultracode: boolean;
  /** Permission modes the selected harness honors; `null` while the catalog
   *  is loading or the harness is unknown (picker keeps every option enabled). */
  readonly supportedPermissionModes: ReadonlyArray<PermissionMode> | null;
  /** Display label of the selected harness, for picker copy. */
  readonly harnessLabel: string | null;
  /**
   * True only when the loaded catalog of the selected harness covers the
   * USER'S model slug - by exact slug OR by alias, since a held alias is a
   * valid runnable selection and not a dead one. The surface emit is NOT gated
   * on this - live-settings / last-run propagate immediately. It is the signal
   * the memory-recording wrapper reads at WRITE time, so an unvalidated or
   * stale remembered slug - sourced from memory, not a loaded list - is never
   * written to memory before the catalog proves it valid. An empty / unresolved
   * slug is covered by neither pass, so is never confirmed - and neither is a
   * display-healed one (`selectionHealedForDisplay`): the catalog covers the
   * row being SHOWN, not the slug the user chose.
   */
  readonly selectionCatalogConfirmed: boolean;
  /**
   * The user's non-empty slug is absent from the loaded catalog, so `selection`
   * presents the catalog's first row in its place. Display and launch only:
   * the raw sticky slug is never rewritten and no settings emit carries the
   * substitute, so the chat's persisted model survives a catalog that merely
   * failed to list it. A catalog is only as trustworthy as the probe behind it
   * - one fabricated or truncated list used to rewrite the chat's model for
   * good, on every device sharing the chat.
   */
  readonly selectionHealedForDisplay: boolean;
}

/** A preview can display the destination catalog but cannot change its remembered picks. */
export function pickMemoryHost(state: ComposerToolbarState): string | null {
  return state.previewSettings ? null : state.catalog.hostId;
}

export interface ComposerToolbarState extends ComposerToolbarDerived {
  readonly previewSettings?: boolean;
  /** Only a deliberate pick, never catalog normalization or restored memory. */
  readonly onExplicitPick?:
    | ((values: Partial<ChatRunSettings>) => void)
    | undefined;
  readonly onUserSettingsChange?: (settings: ChatRunSettings) => void;
  readonly seedKey: string;
  /** Destination for the carried account validation and whether it awaits a list. */
  readonly accountValidationHostId: string | null;
  readonly accountValidationPending: boolean;
  readonly values: ComposerToolbarValues;
  readonly catalog: ComposerToolbarCatalog;
  readonly onSettingsChange: ((settings: ChatRunSettings) => void) | null;
  /**
   * Any edit waits for a concrete model slug. Run edits and retained setting
   * effort also wait for their account's catalog before reaching persistence.
   */
  readonly pendingSettingsEmit: boolean;
  /** Display only, never a model row or evidence of guest capabilities. */
  readonly handoffLabel: {
    readonly hostId: string;
    readonly harnessId: HarnessModelSelection["harnessId"];
    readonly modelSlug: string;
    readonly name: string;
  } | null;
  /**
   * The sandbox this composer's send runs on instead of its host: one staged
   * for a new task, or the resting sandbox a chat's next message wakes;
   * `null` when the send runs on the host. Its Traycer models are the cloud
   * catalog's, so the picker labels and lists Traycer from there, and a
   * resting one is never described as an offline host.
   */
  readonly sandboxRunTarget: "staged" | "resting" | null;
  /** The picked agent is downloading on this host, with nothing else to run it. */
  readonly pickDownloading: boolean;
  /** Immediate launch fence. A recovery can race capture in the same turn,
   * before React publishes the new catalog. */
  readonly checkingNewBot?: boolean;
  /**
   * Where a stage's kept pick (`shownPickValues`) is written: the surface's
   * own draft, so a reload that shows the draft shows that pick. `null` on a
   * surface with no draft. Never the per-host settings `onSettingsChange`
   * writes.
   */
  readonly onShownPickKept: ((settings: ChatRunSettings) => void) | null;
  /**
   * Whether the last catalog push derived under a sandbox's model hold. A
   * stage or a resting sandbox can come or go with no change to the catalog.
   */
  readonly modelHeld: boolean;
  /** The stage in place is a pick, not a draft's returned sandbox restored. */
  readonly stageKeepsShownPick: boolean;
  /**
   * A kept pick still owed to `onShownPickKept`, waiting for its model to
   * resolve so `model: ""` never reaches a draft.
   */
  readonly keptPickUnwritten: boolean;
  /**
   * An automatic fallback affects launch. The original account and its
   * model options stay together in `values` for the next composer.
   */
  readonly defaultAccount: DefaultAccount | null;
  /** Set by an account commit; the surface restores it per draft. */
  readonly accountChosen: boolean;
}

export interface DefaultAccount {
  readonly hostId: string;
  readonly harnessId: ProviderId;
  readonly profileId: string | null;
}

/**
 * The single `(harness, model)` commit funnel. Patches selection + reasoning +
 * tier in one `update()` (one derive, one emit), so a switch never sequences
 * multiple emits. The caller resolves `reasoning` / `serviceTier` from memory
 * before calling; `""` is the no-carry lever (the derive resolves it through
 * the surface's `reasoningFallback`: the selected model's own default for a
 * composer, its lowest for the judge). A `"setting"` store ignores the
 * incoming `reasoning` altogether and decides by the committed pair (see
 * `applyComposerSelection`).
 */
export interface ApplyComposerSelectionInput {
  readonly selection: HarnessModelSelection;
  readonly reasoning: ReasoningLevel;
  readonly serviceTier: ServiceTier;
}

export interface ComposerToolbarActions {
  readonly setPermission: (next: PermissionMode) => void;
  readonly setSelection: (next: HarnessModelSelection) => void;
  readonly applyComposerSelection: (input: ApplyComposerSelectionInput) => void;
  readonly setReasoning: (next: ReasoningLevel) => void;
  readonly setServiceTier: (next: ServiceTier) => void;
  readonly setUltracode: (next: boolean) => void;
  /**
   * Replace the raw values when the seed identity changes (draft swap,
   * settings restored from persistence). No-op when `seedKey` matches the
   * current one, so default-derived re-renders never clobber user edits.
   * Never emits.
   */
  readonly applySeed: (seedKey: string, values: ComposerToolbarValues) => void;
  /**
   * The seed's account as `hostId`'s list resolves it (an alias folded into
   * another row, or an account the list no longer has). The selection follows
   * it while it is still on the seed's account and the person did not pick
   * that account (`recordAccountPick`); every other edit stays.
   *
   * A new `hostId` is a new destination. An account the selection holds off
   * the seed's is checked once that computer's list answers for it
   * (`selection`: the selection's account and what the list says about it):
   * one it keeps stays, a pick included, as the id the list gives it; one it
   * does not list gives way to the seed's account there, or the Terminal
   * login on another provider, and the pick ends. Never emits.
   */
  readonly followSeedProfile: (
    seedKey: string,
    hostId: string | null,
    profileId: string | null,
    selection: SelectionOnList,
  ) => void;
  /**
   * The person picked the selection's account. A list correction of the
   * seed's account never replaces it while this seed and destination last.
   * Never emits.
   */
  readonly recordAccountPick: () => void;
  /** Push fresh catalog data; flushes a deferred emit once the model resolves. */
  readonly setCatalog: (catalog: ComposerToolbarCatalog) => void;
  readonly setOnSettingsChange: (
    onSettingsChange: ((settings: ChatRunSettings) => void) | null,
  ) => void;
  /** Never emits: nobody edited anything. */
  readonly setDefaultAccount: (account: DefaultAccount | null) => void;
  /** Never emits. */
  readonly setAccountChosen: (chosen: boolean) => void;
}

export type ComposerToolbarStoreState = ComposerToolbarState &
  ComposerToolbarActions;

export type ComposerToolbarStore = StoreApi<ComposerToolbarStoreState>;

const EMPTY_MODELS: ReadonlyArray<ModelOption> = [];

/**
 * Why a toolbar store exists - a property of its surface, so it is fixed at
 * creation and never changes.
 *
 * - `"run"`: the store configures a turn about to launch (every composer, the
 *   fork dialogs, the add-node menu). The derived selection is clamped to
 *   what can run here - an unavailable provider is swapped for the first
 *   eligible one, and a slug the loaded catalog does not list is presented as its
 *   first row (`selectionHealedForDisplay`) - and a provider switch is a
 *   composer `HarnessChanged`.
 * - `"setting"`: the store edits a stored value that is shown back exactly as
 *   stored, with any problem explained beside it rather than silently healed.
 *   The selection is never clamped: an unavailable provider stays selected,
 *   and a non-empty slug the catalog does not list is held with no
 *   substitute. An EMPTY slug still resolves to the catalog's default once
 *   that catalog loads, with the emit deferred until it does - that is what
 *   lets a provider switch land on a real model.
 *   And it is not a composer, so `applyComposerSelection` tracks no
 *   `HarnessChanged`.
 */
export type ComposerToolbarPurpose = "run" | "setting";

export interface CreateComposerToolbarStoreInput {
  readonly purpose: ComposerToolbarPurpose;
  readonly seedKey: string;
  readonly values: ComposerToolbarValues;
  readonly onSettingsChange: ((settings: ChatRunSettings) => void) | null;
  /** Seeds `catalog.chatLineCarriesAutoMode`; kept in sync via `setCatalog`. */
  readonly chatLineCarriesAutoMode: boolean | null;
  readonly ultracodeCarried: boolean;
  /** Seeds `catalog.hostId`; kept in sync at runtime via `setCatalog`. */
  readonly hostId: string | null;
  readonly defaultsSignedOutAccount?: boolean;
  /** Seeds `catalog.traycerAccounts`; kept in sync via `setCatalog`. */
  readonly traycerAccounts?: TraycerAccounts;
  /**
   * What an effort the selected model does not advertise clamps to, for
   * display and emit alike (`normalizeReasoningForModel`). Composer surfaces
   * pass `"model-default"`; the Settings judge passes `"lowest"`, the level
   * its host runs an unset effort at. Fixed at creation like `purpose`: it is
   * a property of the surface.
   */
  readonly reasoningFallback: ReasoningFallback;
}

/**
 * Whether `hostId`'s catalog has answered: its harnesses are known and, when
 * it offers any, the selected harness's models are loaded. The selection then
 * holds that host's default model, or none when it offers no agent.
 */
export function catalogSettledFor(
  state: ComposerToolbarState,
  hostId: string | null,
): boolean {
  const { catalog } = state;
  return (
    catalog.hostId === hostId &&
    catalog.harnesses !== undefined &&
    (catalog.harnesses.length === 0 ||
      (catalog.modelsLoaded &&
        catalogMatchesSelection(catalog, state.selection)))
  );
}

export function createComposerToolbarStore(
  input: CreateComposerToolbarStoreInput,
): ComposerToolbarStore {
  const { purpose } = input;
  const policy: ToolbarSurfacePolicy = {
    purpose,
    reasoningFallback: input.reasoningFallback,
    holdsModel: false,
    account: null,
    accountChosen: false,
  };
  const policyFor = (state: ComposerToolbarState): ToolbarSurfacePolicy => ({
    ...policy,
    holdsModel: sandboxHoldsModel(state),
    account: presentedAccount(state),
    accountChosen: state.accountChosen,
  });
  const initialCatalog: ComposerToolbarCatalog = {
    hostId: input.hostId,
    chatLineCarriesAutoMode: input.chatLineCarriesAutoMode,
    ultracodeCarried: input.ultracodeCarried,
    defaultsSignedOutAccount: input.defaultsSignedOutAccount,
    traycerAccounts: input.traycerAccounts,
    harnesses: undefined,
    modelsHarnessId: input.values.selection.harnessId,
    modelsProfileId: input.values.selection.profileId,
    models: EMPTY_MODELS,
    modelsLoaded: false,
    modelsFailed: false,
    // No harness list yet, so nothing to keep a pick against.
    keepsUnavailablePick: false,
  };
  return createStore<ComposerToolbarStoreState>((set, get) => {
    let pendingSettingsLifetime: AccountWriteLifetime | null = null;
    let keptPickLifetime: AccountWriteLifetime | null = null;
    // The account the current seed carries, as last corrected by
    // `followSeedProfile`. A selection still on it is following the seed.
    let seedAccount: SelectionAccount = accountOf(input.values);
    // The computer that correction was for.
    let seedAccountHostId = input.hostId;
    let accountPick: SelectionAccount | null = null;
    // The selection holds an account off the seed's that the current
    // destination's list has not answered for yet.
    let accountUnchecked = false;
    const settleKeptPick = (
      state: ComposerToolbarStoreState,
      input: {
        readonly pickedNow: boolean;
        readonly keepsUnavailablePick: boolean;
        readonly values: ComposerToolbarValues;
        readonly derived: ComposerToolbarDerived;
      },
    ): { readonly pending: boolean; readonly publish: () => void } => {
      if (input.pickedNow) {
        keptPickLifetime =
          pendingSettingsLifetime ?? captureAccountWriteLifetime();
      }
      const lifetime = keptPickLifetime;
      const owed =
        input.pickedNow ||
        (state.keptPickUnwritten && input.keepsUnavailablePick);
      const settings = owed
        ? keptPickSettings(input.values, input.derived)
        : null;
      const pending = owed && settings === null;
      if (!pending) keptPickLifetime = null;
      return {
        pending,
        publish: () => {
          if (settings !== null && lifetime !== null) {
            applyAccountWrite(lifetime, () =>
              state.onShownPickKept?.(settings),
            );
          }
        },
      };
    };
    const publishDeferredSettings = (
      state: ComposerToolbarStoreState,
      derived: ComposerToolbarDerived,
      lifetime: AccountWriteLifetime | null,
    ): void => {
      const publish = (): void => {
        const settings = withoutDefaultAccount(
          settingsFromDerived(derived),
          get(),
        );
        state.onSettingsChange?.(settings);
        state.onUserSettingsChange?.(settings);
      };
      if (purpose === "setting") publish();
      else if (lifetime !== null) applyAccountWrite(lifetime, publish);
    };
    const update = (patch: Partial<ComposerToolbarValues>): void => {
      const state = get();
      const values = { ...state.values, ...patch };
      const handoffLabel = patch.selection ? null : state.handoffLabel;
      const derived = deriveToolbarState(
        values,
        state.catalog,
        state,
        policyFor(state),
      );
      const settings = settingsFromDerived(derived);
      // Never persist a surface-rerouted harness. When the derived harness
      // differs from the user's raw choice it was clamped by the surface
      // (an unavailable-harness fallback) - that clamp is display/launch-only,
      // so emitting it would overwrite the sticky harness the user actually
      // picked. Hold the edit until the derived harness matches the chosen one
      // again (the harness becoming available).
      const rerouted =
        derived.selection.harnessId !== values.selection.harnessId;
      const catalogMatchesAccount = catalogMatchesSelection(
        state.catalog,
        derived.selection,
      );
      const needsAccountCatalog =
        purpose === "run" || values.reasoning.length > 0;
      // A run's account change, or a setting's retained effort, waits for that
      // account's catalog. A setting's named-default provider switch carries no
      // effort and commits at once. Other edits defer when the slug is still
      // unresolved (catalog loading), the
      // harness was surface-rerouted, or the slug is a display-only heal - the
      // surface emit (live-settings/last-run) is NOT gated on catalog
      // confirmation. Memory integrity is enforced at the write site (the
      // recording wrapper reads `selectionCatalogConfirmed`), so the toolbar
      // still propagates a held remembered slug immediately. A healed slug is
      // held like a reroute: the substitute row is what a Send launches on
      // (the submit path reads the derived state), but it is never written to
      // the chat as its model - the user's next explicit model pick flushes
      // the deferred edit together with the real choice.
      if (
        state.catalog.waitingForPack ||
        settings.model.length === 0 ||
        rerouted ||
        derived.selectionHealedForDisplay ||
        (needsAccountCatalog &&
          (!catalogMatchesAccount ||
            (state.pendingSettingsEmit &&
              !state.catalog.modelsLoaded &&
              (purpose === "setting" || !state.catalog.modelsFailed))))
      ) {
        pendingSettingsLifetime = captureAccountWriteLifetime();
        set({ values, ...derived, handoffLabel, pendingSettingsEmit: true });
        return;
      }
      const { values: releasedValues, derived: releasedDerived } =
        resolveReleasedToolbarState({
          values,
          derived,
          catalog: state.catalog,
          previous: state,
          policy: policyFor(state),
          release: state.pendingSettingsEmit,
        });
      pendingSettingsLifetime = null;
      set({
        values: releasedValues,
        ...releasedDerived,
        handoffLabel,
        pendingSettingsEmit: false,
      });
      const releasedSettings = withoutDefaultAccount(
        settingsFromDerived(releasedDerived),
        get(),
      );
      state.onSettingsChange?.(releasedSettings);
      state.onUserSettingsChange?.(releasedSettings);
    };

    return {
      seedKey: input.seedKey,
      accountValidationHostId: input.hostId,
      accountValidationPending: false,
      values: input.values,
      catalog: initialCatalog,
      ...deriveToolbarState(input.values, initialCatalog, null, policy),
      onSettingsChange: input.onSettingsChange,
      pendingSettingsEmit: false,
      sandboxRunTarget: null,
      handoffLabel: null,
      pickDownloading: false,
      onShownPickKept: null,
      modelHeld: false,
      stageKeepsShownPick: false,
      keptPickUnwritten: false,
      defaultAccount: null,
      accountChosen: false,

      setPermission: (next) => {
        update({ permission: next });
        get().onExplicitPick?.({ permissionMode: next });
      },
      // No permission clamp here: the derived `permission` clamps against the
      // (possibly new) harness's supported modes in one place, for display
      // and emit alike. `HarnessChanged` analytics is NOT tracked here - every
      // UI harness change now commits via `applyComposerSelection` (which owns
      // the track); `setSelection` is the low-level setter for tests / internal
      // same-harness model edits only.
      setSelection: (next) => {
        update({
          selection: next,
          ultracode: next.harnessId === "claude" && get().values.ultracode,
        });
      },
      // The combined commit path used by every memory-aware entry point. A
      // single `update()` with all three values patched emits at most once - a
      // harness switch restores its remembered model/effort/tier (or the
      // model's own defaults via the `""` no-carry lever) without the multiple
      // emits that sequenced `setSelection`/`setReasoning`/`setServiceTier`
      // calls would produce. Owns the `HarnessChanged` analytics for this path,
      // which a `"setting"` store skips: its switches are not a composer's.
      applyComposerSelection: ({ selection, reasoning, serviceTier }) => {
        const previous = get().values;
        if (
          purpose === "run" &&
          previous.selection.harnessId !== selection.harnessId
        ) {
          Analytics.getInstance().track(AnalyticsEvent.HarnessChanged, {
            from: previous.selection.harnessId,
            to: selection.harnessId,
          });
        }
        // A `"setting"` store owns its effort and ignores the one the funnel
        // passes in. `commitSelection` reads composer memory, which a setting
        // is not allowed to inherit: its catalog `hostId` is `null`, but the
        // memory store's pre-host `legacy` tier answers a `null` host too, so
        // an old composer effort for the same model would arrive here and
        // move the setting on a click that changed nothing. What the commit
        // means for the effort is decided by the (harness, model) pair alone:
        // the same pair (a re-click of the checked row, a same-provider rail
        // click that keeps the model, an account change) keeps the current
        // effort, and a fresh pick starts from `""`, which the derive resolves
        // through the surface's fallback - the new model's lowest for the
        // judge. Effort ladders are not comparable across models, and a run
        // store never carries one across models either (its memory is per
        // pair).
        const samePair =
          previous.selection.harnessId === selection.harnessId &&
          previous.selection.modelSlug === selection.modelSlug;
        const settingReasoning = samePair ? previous.reasoning : "";
        update({
          selection,
          reasoning: purpose === "setting" ? settingReasoning : reasoning,
          serviceTier,
          ultracode: selection.harnessId === "claude" && previous.ultracode,
        });
      },
      setReasoning: (next) => {
        update({ reasoning: next });
        get().onExplicitPick?.({ reasoningEffort: next || null });
      },
      setServiceTier: (next) => {
        update({ serviceTier: next });
        get().onExplicitPick?.({ serviceTier: next || null });
      },
      setUltracode: (next) => {
        update({
          ultracode: get().values.selection.harnessId === "claude" && next,
        });
        get().onExplicitPick?.({ ultracode: next });
      },

      applySeed: (seedKey, values) => {
        const state = get();
        if (state.seedKey === seedKey) return;
        // A seed that names what the box already holds takes nothing from an
        // edit that still waits for its provider's models.
        if (
          !state.previewSettings &&
          state.pendingSettingsEmit &&
          seedNamesHeldValues(values, state)
        ) {
          seedAccount = accountOf(values);
          set({ seedKey, values });
          return;
        }
        const derived = deriveToolbarState(
          values,
          state.catalog,
          state,
          policyFor(state),
        );
        pendingSettingsLifetime = null;
        keptPickLifetime = null;
        seedAccount = accountOf(values);
        accountPick = null;
        accountUnchecked = false;
        set({
          seedKey,
          accountValidationPending: false,
          values,
          ...derived,
          // A new seed supersedes any edit queued under the previous one.
          pendingSettingsEmit: false,
          keptPickUnwritten: false,
        });
      },

      followSeedProfile: (seedKey, hostId, profileId, selection) => {
        const state = get();
        if (state.seedKey !== seedKey) return;
        const current = state.values.selection;
        const picked =
          accountPick !== null && sameAccount(current, accountPick);
        const following = sameAccount(current, seedAccount) && !picked;
        if (hostId !== seedAccountHostId) {
          seedAccountHostId = hostId;
          accountUnchecked = !following;
        }
        const seedHarness = current.harnessId === seedAccount.harnessId;
        seedAccount = { harnessId: seedAccount.harnessId, profileId };
        // An answer read for another account than the one held now says
        // nothing about it.
        const onList: AccountOnList = sameAccount(current, selection.account)
          ? selection.onList
          : { kind: "unanswered" };
        let nextProfileId = current.profileId;
        if (accountUnchecked && onList.kind !== "unanswered") {
          accountUnchecked = false;
          if (onList.kind === "kept") {
            nextProfileId = onList.profileId;
            if (picked)
              accountPick = {
                harnessId: current.harnessId,
                profileId: nextProfileId,
              };
          } else {
            nextProfileId = seedHarness ? profileId : null;
            accountPick = null;
          }
        } else if (following) {
          nextProfileId = profileId;
        }
        const validationChanged =
          state.accountValidationHostId !== seedAccountHostId ||
          state.accountValidationPending !== accountUnchecked;
        if (nextProfileId === current.profileId) {
          if (validationChanged)
            set({
              accountValidationHostId: seedAccountHostId,
              accountValidationPending: accountUnchecked,
            });
          return;
        }
        const values = {
          ...state.values,
          selection: { ...current, profileId: nextProfileId },
        };
        set({
          values,
          accountValidationHostId: seedAccountHostId,
          accountValidationPending: accountUnchecked,
          ...deriveToolbarState(values, state.catalog, state, policyFor(state)),
        });
      },

      recordAccountPick: () => {
        accountPick = accountOf(get().values);
      },

      setCatalog: (catalog) => {
        const state = get();
        const { holdsModel } = policyFor(state);
        if (settledOn(state, catalog, holdsModel)) return;
        const keptDerived = deriveToolbarState(
          state.values,
          catalog,
          state,
          policyFor(state),
        );
        // A stage can keep its shown pick.
        const kept = shownPickValues(state, catalog, keptDerived);
        const values = kept ?? state.values;
        const derived =
          kept === null
            ? keptDerived
            : deriveToolbarState(kept, catalog, state, policyFor(state));
        // The emit decision lives in one named, testable place. A kept pick
        // takes any deferred edit with it to the draft: its emit would carry
        // the kept pick to the host's settings too.
        const emit =
          kept === null &&
          decideCatalogTransition(state, derived, catalog, purpose);
        const { values: releasedValues, derived: releasedDerived } =
          resolveReleasedToolbarState({
            values,
            derived,
            catalog,
            previous: state,
            policy: policyFor(state),
            release: emit,
          });
        const keptWrite = settleKeptPick(state, {
          pickedNow: kept !== null,
          keepsUnavailablePick: catalog.keepsUnavailablePick,
          values: releasedValues,
          derived: releasedDerived,
        });
        const lifetime = pendingSettingsLifetime;
        if (emit || kept !== null) pendingSettingsLifetime = null;
        set({
          catalog,
          values: releasedValues,
          modelHeld: holdsModel,
          ...releasedDerived,
          // Only an emit clears the deferred flag; a silent push leaves it as-is.
          pendingSettingsEmit:
            emit || kept !== null ? false : state.pendingSettingsEmit,
          keptPickUnwritten: keptWrite.pending,
        });
        if (emit) publishDeferredSettings(state, releasedDerived, lifetime);
        keptWrite.publish();
      },

      setOnSettingsChange: (onSettingsChange) => {
        if (get().onSettingsChange === onSettingsChange) return;
        set({ onSettingsChange });
      },

      setDefaultAccount: (account) => {
        const state = get();
        if (sameDefaultAccount(state.defaultAccount, account)) return;
        const next = { ...state, defaultAccount: account };
        set({
          defaultAccount: account,
          ...deriveToolbarState(
            state.values,
            state.catalog,
            state,
            policyFor(next),
          ),
        });
      },

      setAccountChosen: (chosen) => {
        const state = get();
        if (state.previewSettings || state.accountChosen === chosen) return;
        const next = { ...state, accountChosen: chosen };
        set({
          accountChosen: chosen,
          ...deriveToolbarState(
            state.values,
            state.catalog,
            state,
            policyFor(next),
          ),
        });
      },
    };
  });
}

/** Clear only a released inherited tier; a discovery outage keeps an existing pick. */
function resolveReleasedToolbarState(input: {
  readonly values: ComposerToolbarValues;
  readonly derived: ComposerToolbarDerived;
  readonly catalog: ComposerToolbarCatalog;
  readonly previous: ComposerToolbarDerived;
  readonly policy: ToolbarSurfacePolicy;
  readonly release: boolean;
}): {
  readonly values: ComposerToolbarValues;
  readonly derived: ComposerToolbarDerived;
} {
  if (
    !input.release ||
    input.policy.purpose !== "run" ||
    !input.catalog.modelsFailed
  ) {
    return { values: input.values, derived: input.derived };
  }
  // Recovery must not restore a speed inherited from the previous account.
  const values = { ...input.values, serviceTier: "" };
  return {
    values,
    derived: deriveToolbarState(
      values,
      input.catalog,
      input.previous,
      input.policy,
    ),
  };
}

export function catalogMatchesSelection(
  catalog: ComposerToolbarCatalog,
  selection: HarnessModelSelection,
): boolean {
  return sharesModelList(
    {
      harnessId: catalog.modelsHarnessId,
      profileId: catalog.modelsProfileId,
    },
    selection,
  );
}

/** Every Traycer account lists the same models. */
function sharesModelList(a: SelectionAccount, b: SelectionAccount): boolean {
  return (
    a.harnessId === b.harnessId &&
    (a.harnessId === "traycer" || a.profileId === b.profileId)
  );
}

export type SelectionAccount = Pick<
  HarnessModelSelection,
  "harnessId" | "profileId"
>;

/** The selection's account, and what the destination's list says about it. */
export interface SelectionOnList {
  readonly account: SelectionAccount;
  readonly onList: AccountOnList;
}

function seedNamesHeldValues(
  seed: ComposerToolbarValues,
  state: ComposerToolbarState,
): boolean {
  const held = state.values;
  return (
    seed.selection.harnessId === held.selection.harnessId &&
    seed.selection.profileId === held.selection.profileId &&
    seed.selection.modelSlug === held.selection.modelSlug &&
    seed.reasoning === held.reasoning &&
    seed.serviceTier === held.serviceTier &&
    seed.ultracode === held.ultracode &&
    (seed.permission === held.permission ||
      seed.permission === state.permission)
  );
}

function accountOf(values: ComposerToolbarValues): SelectionAccount {
  const { harnessId, profileId } = values.selection;
  return { harnessId, profileId };
}

function sameAccount(a: SelectionAccount, b: SelectionAccount): boolean {
  return a.harnessId === b.harnessId && a.profileId === b.profileId;
}

function presentedAccount(
  state: Pick<ComposerToolbarState, "defaultAccount" | "accountChosen">,
): DefaultAccount | null {
  return state.accountChosen ? null : state.defaultAccount;
}

function sameDefaultAccount(
  a: DefaultAccount | null,
  b: DefaultAccount | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.hostId === b.hostId &&
    a.harnessId === b.harnessId &&
    a.profileId === b.profileId
  );
}

/** The underlying profile for history when an automatic account is shown. */
function profileIdForRunHistory(
  state: Pick<
    ComposerToolbarState,
    "values" | "selection" | "defaultAccount" | "accountChosen" | "catalog"
  >,
): string | null | undefined {
  const { selection } = state;
  if (selection.harnessId === "traycer") {
    const own = state.values.selection;
    const profileId = own.harnessId === "traycer" ? own.profileId : null;
    return profileId === selection.profileId ? undefined : profileId;
  }
  const account = presentedAccount(state);
  if (
    account === null ||
    state.catalog.hostId !== account.hostId ||
    state.catalog.defaultsSignedOutAccount !== true ||
    state.selection.harnessId !== account.harnessId ||
    state.selection.profileId !== account.profileId
  ) {
    return undefined;
  }
  return state.values.selection.harnessId === state.selection.harnessId
    ? state.values.selection.profileId
    : null;
}

/**
 * Whether another agent or model is shown, and launched, in place of the
 * person's own: their agent cannot run here, or its list lacks their model.
 */
export function showsAnotherPick(
  state: Pick<
    ComposerToolbarState,
    "values" | "selection" | "selectionHealedForDisplay"
  >,
): boolean {
  return (
    state.selection.harnessId !== state.values.selection.harnessId ||
    state.selectionHealedForDisplay
  );
}

/** The account shown to pay for a Traycer pick that names none, else `null`. */
export function payerShownByDefault(
  state: Pick<ComposerToolbarState, "values" | "selection">,
): string | null {
  return state.selection.harnessId === "traycer" &&
    state.values.selection.profileId === null
    ? state.selection.profileId
    : null;
}

/**
 * Whether Send waits for the model list of the agent shown. That list settles
 * an edit, and names the model when none is. One that answered or failed is
 * never waited for: without a model from it, Send asks for one. Nor is an edit
 * held only because another agent or model is shown in the pick's place: Send
 * launches on the one shown, and the edit is written once the pick is back.
 *
 * `launchesShown` is whether Send launches with the settings shown. A thread
 * whose bot's settings are unread sends none, so it needs no model.
 */
export function launchSettingsPending(
  state: ComposerToolbarState,
  launchesShown: boolean,
): boolean {
  const { catalog, selection } = state;
  const listPending =
    !catalogMatchesSelection(catalog, selection) ||
    (!catalog.modelsLoaded && !catalog.modelsFailed);
  return (
    listPending &&
    (state.pendingSettingsEmit ||
      (launchesShown && selection.modelSlug.length === 0))
  );
}

export type RunHistoryOverride = Pick<ChatRunSettings, "profileId"> &
  Partial<ChatRunSettings>;

/**
 * Capture at the same time as Send. A fallback account may list a different
 * model or clamp effort and speed. Keep those substitutions out of history,
 * including when the sandbox completes the send after the toolbar has moved.
 */
export function runHistoryOverride(
  state: ComposerToolbarState,
): RunHistoryOverride | undefined {
  const { values } = state;
  if (showsAnotherPick(state)) return buildChatRunSettings(values);
  const profileId = profileIdForRunHistory(state);
  if (profileId === undefined || profileId === state.selection.profileId)
    return undefined;
  if (values.selection.modelSlug.length === 0) return { profileId };
  const { model, reasoningEffort, serviceTier } = buildChatRunSettings(values);
  return { profileId, model, reasoningEffort, serviceTier };
}

export function withoutDefaultAccount(
  settings: ChatRunSettings,
  state: ComposerToolbarState,
): ChatRunSettings {
  const history = runHistoryOverride(state);
  return history === undefined ? settings : { ...settings, ...history };
}

/** The model's name as the toolbar's chip shows it. */
export function chipModelName(state: ComposerToolbarState): string {
  return state.selectedModel === null
    ? state.selection.modelSlug
    : modelDisplayLabel(state.selectedModel);
}

export function settingsFromDerived(
  derived: ComposerToolbarDerived,
): ChatRunSettings {
  return buildChatRunSettings({
    selection: derived.selection,
    permission: derived.permission,
    reasoning: derived.reasoning,
    // Already clamped to the selected model in `deriveToolbarState` (the single
    // site shared with the picker display); the codex-adapter still re-filters
    // on the wire as defense-in-depth.
    serviceTier: derived.serviceTier,
    ultracode: derived.ultracode,
  });
}

/**
 * What an agent started while the first message is written launches with, or
 * `null` while the picked agent downloads. The host fails such a start, and a
 * failed start is not tried again for the same launch, so a Send after the
 * install would find no agent started.
 */
export function earlyStartSettings(
  state: ComposerToolbarState,
): ChatRunSettings | null {
  return state.pickDownloading ||
    state.checkingNewBot ||
    state.catalog.waitingForPack
    ? null
    : settingsFromDerived(state);
}

/**
 * A resting chat's Traycer models are listed by the cloud catalog, which does
 * speak for its sandbox: one no longer offered resolves as in an awake chat.
 */
function sandboxHoldsModel(state: ComposerToolbarState): boolean {
  return (
    state.sandboxRunTarget === "staged" ||
    (state.sandboxRunTarget === "resting" &&
      state.values.selection.harnessId !== "traycer")
  );
}

/** The surface's fixed choices, threaded into every derive together. */
interface ToolbarSurfacePolicy {
  readonly purpose: ComposerToolbarPurpose;
  readonly reasoningFallback: ReasoningFallback;
  /**
   * The send runs on a sandbox this catalog does not speak for, so the pick's
   * model is held as it is, name included, whatever is listed here. No catalog
   * moves the chip off it; the sandbox says whether it runs that model.
   */
  readonly holdsModel: boolean;
  readonly account: DefaultAccount | null;
  readonly accountChosen: boolean;
}

function deriveToolbarState(
  values: ComposerToolbarValues,
  catalog: ComposerToolbarCatalog,
  previous: ComposerToolbarDerived | null,
  policy: ToolbarSurfacePolicy,
): ComposerToolbarDerived {
  const { reasoningFallback, holdsModel } = policy;
  const availabilitySelection = presentedHarnessSelection(
    values.selection,
    catalog,
    policy,
    previous,
  );
  // Resolve only against the presented harness and account's catalog.
  const catalogBelongsToSelection = catalogMatchesSelection(
    catalog,
    availabilitySelection,
  );
  const models = catalogBelongsToSelection ? catalog.models : EMPTY_MODELS;
  // Loaded ONLY when this harness's own models query has resolved - sourced from
  // the explicit `modelsLoaded` status, never inferred from `models.length`, so
  // a provider whose list loads empty (resolve a fallback / hold the emit) is
  // distinguishable from one still loading (hold the slug for display).
  const catalogLoadedForSelection =
    catalogBelongsToSelection && catalog.modelsLoaded;
  const resolvedSlug = presentedModelSlug(
    availabilitySelection,
    models,
    catalogLoadedForSelection,
    policy,
  );
  const selection: HarnessModelSelection =
    resolvedSlug === availabilitySelection.modelSlug
      ? availabilitySelection
      : {
          harnessId: availabilitySelection.harnessId,
          modelSlug: resolvedSlug,
          profileId: availabilitySelection.profileId,
        };
  const { selectionHealedForDisplay, selectionCatalogConfirmed } =
    classifyResolvedSlug(
      availabilitySelection.modelSlug,
      selection,
      models,
      catalogLoadedForSelection,
    );
  const selectedModel = presentedModel(models, selection, previous, holdsModel);
  // Harness-level capabilities (currently just supportedPermissionModes) come
  // from `listGuiHarnesses`. `null` covers both "catalog still loading" and
  // "selected harness id isn't in it"; `normalizePermissionMode`
  // short-circuits on null so neither state triggers a silent rewrite, and
  // the host-side `assertPermissionModeSupported` is the safety net in
  // that window.
  const selectedHarness =
    catalog.harnesses?.find((harness) => harness.id === selection.harnessId) ??
    null;
  const supportedPermissionModes =
    selectedHarness?.supportedPermissionModes ?? null;
  // The HOST's own line, which no row in the catalog can answer. A pre-`auto`
  // host serves unconstrained rows like any other, so without this a sticky
  // `auto` survives the clamp on a machine whose `chat.subscribe` line cannot
  // carry the enum.
  //
  // Read straight off the negotiated-manifest registry rather than through a
  // hook, because this is a store: `getNegotiatedHostMethodVersion` is a plain
  // module function and `stores/epics/open-epic/doc-record-arms.ts` reads it
  // the same way. An unrecorded handshake answers `null`, which
  // `catalogLineKnowsAutoMode` reads as "cannot spell it" - the safe direction,
  // and the same hold every other gate on this line takes.
  const hostKnowsAutoMode =
    catalog.hostId === null
      ? // No host in scope yet - not a host that cannot spell `auto`. The
        // clamp passes the mode through and re-runs when a catalog arrives.
        null
      : autoModeOfferableHere(
          getNegotiatedHostMethodVersion(
            catalog.hostId,
            "agent.gui.listHarnesses",
          ),
          // The second proof, which the registry above cannot supply: that
          // line says the host can OFFER `auto`, and a different method
          // CARRIES it. This is the clamp, so it is what actually decides the
          // value the composer SENDS - the picker's own gate only decides what
          // it shows.
          catalog.chatLineCarriesAutoMode,
        );
  const derived: ComposerToolbarDerived = {
    selection,
    selectedModel,
    ultracode: selection.harnessId === "claude" && values.ultracode,
    permission: normalizePermissionMode(
      values.permission,
      supportedPermissionModes,
      hostKnowsAutoMode,
    ),
    reasoning: normalizeReasoningForModel(
      values.reasoning,
      selectedModel,
      reasoningFallback,
    ),
    // Clamp the sticky tier to the selected model (single site for display AND
    // emit) so a tier carried over from another model - e.g. Codex "priority"
    // after a switch to Claude, whose upgrade tier is "fast" - is dropped here
    // instead of leaking onto the turn as a stale "Fast mode on".
    serviceTier: normalizeServiceTierForModel(
      values.serviceTier,
      selectedModel,
    ),
    supportedPermissionModes,
    harnessLabel: selectedHarness?.label ?? null,
    selectionCatalogConfirmed,
    selectionHealedForDisplay,
  };
  // Preserve the previous `selection` reference when nothing changed so slice
  // subscribers (picker, send gate) don't wake on every catalog push. Must
  // compare `profileId` too - a same-harness/same-model profile switch (the
  // common turn-boundary case) would otherwise be silently discarded back to
  // the previous profile.
  if (
    previous !== null &&
    previous.selection.harnessId === derived.selection.harnessId &&
    previous.selection.modelSlug === derived.selection.modelSlug &&
    previous.selection.profileId === derived.selection.profileId
  ) {
    return { ...derived, selection: previous.selection };
  }
  return derived;
}

/**
 * How the derived slug relates to the user's raw one, once the catalog for the
 * harness has loaded.
 *
 * `selectionHealedForDisplay`: a non-empty raw slug the loaded catalog cannot
 * resolve is presented as the first row - for display and launch only. Never
 * written back, never emitted, never confirmed.
 *
 * `selectionCatalogConfirmed`: true ONLY when the loaded catalog covers the
 * USER'S slug - by exact slug or by alias. The surface emit is NOT gated on
 * this (live-settings propagate immediately); it is the signal the
 * `recordingOnSettingsChange` wrapper reads at write time so an unvalidated /
 * stale remembered slug is never written to memory before the catalog proves
 * it valid. The display-healed substitute is covered by the catalog but is not
 * the user's choice, so it is excluded: memory keeps the slug the user picked
 * until they pick another.
 */
function classifyResolvedSlug(
  rawSlug: string,
  selection: HarnessModelSelection,
  models: ReadonlyArray<ModelOption>,
  catalogLoadedForSelection: boolean,
): {
  selectionHealedForDisplay: boolean;
  selectionCatalogConfirmed: boolean;
} {
  const selectionHealedForDisplay =
    catalogLoadedForSelection &&
    rawSlug.length > 0 &&
    selection.modelSlug !== rawSlug;
  const selectionCatalogConfirmed =
    catalogLoadedForSelection &&
    !selectionHealedForDisplay &&
    modelCoveredByCatalog(models, selection.harnessId, selection.modelSlug);
  return { selectionHealedForDisplay, selectionCatalogConfirmed };
}

/**
 * The values that keep the pick on screen when a sandbox is staged on this
 * composer's host, or `null` to keep `values` as they are. That host shows a
 * reroute or a healed model when it cannot run the raw pick, and the stage
 * would put a pick the person never saw on the toolbar. The pick shown is the
 * person's, so it becomes the raw one: a stage that does not offer it refuses
 * it at Send.
 *
 * Only a stage the person picked: a restored stage returns its draft's own
 * pick, a resting chat keeps its own, and an agent downloading on this host is
 * held as the raw pick. Written to this store and the surface's draft
 * (`onShownPickKept`), never emitted: the surface's emit also writes per-host
 * last-used settings and harness memory, which are not this composer's to move.
 */
function shownPickValues(
  state: ComposerToolbarState,
  catalog: ComposerToolbarCatalog,
  kept: ComposerToolbarDerived,
): ComposerToolbarValues | null {
  const shown = state.selection;
  if (
    !state.stageKeepsShownPick ||
    state.modelHeld ||
    catalog.hostId !== state.catalog.hostId ||
    sameShownPick(shown, state.values.selection) ||
    sameShownPick(shown, kept.selection)
  )
    return null;
  const profileId = profileIdForRunHistory(state);
  return {
    ...state.values,
    selection: profileId === undefined ? shown : { ...shown, profileId },
    reasoning: state.reasoning,
    serviceTier: state.serviceTier,
  };
}

/**
 * The settings a kept pick writes to the draft: the pick itself, never a
 * catalog's heal of it, with a model it had none for once that resolves. `null`
 * until there is a model to write, or while another harness is presented.
 */
function keptPickSettings(
  values: ComposerToolbarValues,
  derived: ComposerToolbarDerived,
): ChatRunSettings | null {
  if (derived.selection.harnessId !== values.selection.harnessId) return null;
  // The pick's own account: a default account shown in its place is not it.
  const selection =
    values.selection.modelSlug.length > 0
      ? values.selection
      : { ...derived.selection, profileId: values.selection.profileId };
  return selection.modelSlug.length > 0
    ? settingsFromDerived({ ...derived, selection })
    : null;
}

/** The model listed for `selection`, or the one a held pick stays on. */
function presentedModel(
  models: ReadonlyArray<ModelOption>,
  selection: HarnessModelSelection,
  previous: ComposerToolbarDerived | null,
  holdsModel: boolean,
): ModelOption | null {
  const listed = findSelectedModel(models, selection);
  if (listed !== null || !holdsModel || previous === null) return listed;
  return sharesModelList(previous.selection, selection) &&
    previous.selection.modelSlug === selection.modelSlug
    ? previous.selectedModel
    : null;
}

function sameShownPick(
  a: HarnessModelSelection,
  b: HarnessModelSelection,
): boolean {
  return (
    a.harnessId === b.harnessId &&
    a.modelSlug === b.modelSlug &&
    a.profileId === b.profileId
  );
}

/**
 * Decide, on a fresh catalog push, whether the resolved settings should EMIT to
 * the surface. Only a DEFERRED user edit ever emits from here: a catalog load
 * on its own never changes the chat's settings.
 *
 * In particular a catalog that does not list the user's slug does NOT emit the
 * first-row substitute, and the raw sticky slug is NOT rewritten to it. That
 * "self-heal" used to be the policy, and it turned a single bad catalog into a
 * permanent rewrite: a harness probe that timed out answered with a fabricated
 * one-row catalog, the store healed every chat on that harness onto the
 * fabricated id, persisted it, and every later turn failed to select a model
 * the CLI never knew - on every device sharing the chat, since each healed
 * toward the first row of whatever list IT had been handed. The substitute is
 * display/launch only (`selectionHealedForDisplay`); the persisted model only
 * changes when the user picks one.
 */
function decideCatalogTransition(
  state: ComposerToolbarState,
  derived: ComposerToolbarDerived,
  catalog: ComposerToolbarCatalog,
  purpose: ComposerToolbarPurpose,
): boolean {
  // Reroute guard: never emit while the derived harness is a surface clamp of
  // the user's choice, or the rerouted harness would leak into settings.
  const rerouted =
    derived.selection.harnessId !== state.values.selection.harnessId;
  return (
    state.pendingSettingsEmit &&
    (catalog.modelsLoaded || (purpose === "run" && catalog.modelsFailed)) &&
    catalogMatchesSelection(catalog, derived.selection) &&
    !rerouted &&
    !derived.selectionHealedForDisplay &&
    derived.selection.modelSlug.length > 0
  );
}

/** Nothing a push derives from has moved since the last one. */
function settledOn(
  state: ComposerToolbarState,
  catalog: ComposerToolbarCatalog,
  holdsModel: boolean,
): boolean {
  return state.modelHeld === holdsModel && sameCatalog(state.catalog, catalog);
}

function sameCatalog(
  a: ComposerToolbarCatalog,
  b: ComposerToolbarCatalog,
): boolean {
  return (
    // A host switch with an otherwise-identical (cached) catalog must still
    // land: `hostId` keys the memory reads/writes downstream of this store.
    a.hostId === b.hostId &&
    a.ultracodeCarried === b.ultracodeCarried &&
    a.harnesses === b.harnesses &&
    a.modelsHarnessId === b.modelsHarnessId &&
    a.modelsProfileId === b.modelsProfileId &&
    a.models === b.models &&
    // Must compare the load status: a pure loading -> loaded transition (e.g. a
    // catalog that loads empty, where `models` stays the same `[]`) would
    // otherwise be skipped here, stranding a deferred emit that never flushes.
    a.modelsLoaded === b.modelsLoaded &&
    a.modelsFailed === b.modelsFailed &&
    a.guestModelsAnswered === b.guestModelsAnswered &&
    a.defaultsSignedOutAccount === b.defaultsSignedOutAccount &&
    a.traycerAccounts === b.traycerAccounts &&
    // A pick kept or swapped is a different presented selection: a stage
    // written, or a sandbox's row answering after its catalog, changes
    // nothing else.
    a.newBotPack === b.newBotPack &&
    a.waitingForPack === b.waitingForPack &&
    a.newBotRetry === b.newBotRetry &&
    a.keepsUnavailablePick === b.keepsUnavailablePick &&
    // The third field to belong here for the same reason as the two above, and
    // the costliest to omit: `deriveToolbarState` reads this one as the CLAMP
    // that decides the permission mode the composer actually sends. Left out,
    // a catalog whose only change is `true` -> `false` returned early, the
    // toolbar kept `permission: "auto"`, and the ordinary composer's submit
    // path copied it into `ChatRunSettings` with no further live-session
    // clamp - so `projectChatClientFrameForVersion` refused the send outright.
    // The tile-owned next-step, compact and inline-edit paths clamp
    // separately and do not cover this one.
    a.chatLineCarriesAutoMode === b.chatLineCarriesAutoMode
  );
}

// Whether the loaded catalog covers this slug by EITHER pass. Exact-only
// membership would answer "no" for a held alias - a selection that renders,
// runs, and is exactly what the user asked for - and so would suppress every
// downstream memory write for it. Coverage and write-permission are different
// questions; `resolveModelSlug` answers the second.
export function modelCoveredByCatalog(
  models: ReadonlyArray<ModelOption>,
  harnessId: ProviderId,
  modelSlug: string,
): boolean {
  return modelMatchIsCovered(
    resolveModelBySlug(modelsForHarness(models, harnessId), modelSlug),
  );
}

// Resolve the concrete model slug the selection presents from a remembered /
// seeded slug that is NOT guaranteed to exist in the loaded catalog:
// - present in the loaded catalog -> keep it (valid);
// - still loading -> hold the slug verbatim ("" stays "", a non-empty remembered
//   slug stays for display), so a valid selection is never reset mid-load;
// - loaded but empty / absent -> first model (an empty slug resolves to the
//   preferred model; a non-empty-but-absent slug was DELISTED).
//
// What it returns is the DERIVED slug only; the raw sticky
// `values.selection.modelSlug` is never rewritten from it:
//
//   - Any alias match holds the slug verbatim. Rewriting it to the matched
//     row's slug looks like a repair and is the opposite: rows are keyed by
//     entitlement-decorated names that themselves float, so healing a pinned
//     `claude-sonnet-5` onto the row `sonnet` trades a version pin for a
//     pointer that follows the account to the next Sonnet. Ambiguity makes it
//     worse (`default` and `opus[1m]` tie, so first-in-order picks by catalog
//     accident) but is not what makes it wrong. Holding costs nothing: the
//     read-only `findSelectedModel` resolves the same alias, so the row renders,
//     answers capability questions, and runs - only the stored string is left
//     alone. See the `alias` variant of `ModelMatch`.
//   - `none` - loaded, and no row claims the slug by either pass - presents
//     the preferred model in its place, for display and launch only
//     (`selectionHealedForDisplay`).
//
// A `"setting"` store never takes that last branch: its non-empty slug is the
// stored value and is held verbatim, listed or not (see `presentedModelSlug`).
function resolveModelSlug(
  harnessId: ProviderId,
  modelSlug: string,
  models: ReadonlyArray<ModelOption>,
  catalogLoadedForSelection: boolean,
): string {
  if (modelSlug.length === 0) {
    return catalogLoadedForSelection
      ? (findDefaultModel(models)?.slug ?? "")
      : "";
  }
  const match = resolveModelBySlug(
    modelsForHarness(models, harnessId),
    modelSlug,
  );
  if (modelMatchIsCovered(match)) return modelSlug;
  if (!catalogLoadedForSelection) return modelSlug;
  return findDefaultModel(models)?.slug ?? "";
}

// The model slug a store presents for its (already presented) selection. A
// `"setting"` store holds a non-empty slug verbatim - a slug the loaded catalog
// no longer lists is still what is stored, so it is shown as such rather than
// healed onto the first row. Only an EMPTY slug resolves, to the catalog
// default once it loads, exactly as a run store's does.
function presentedModelSlug(
  selection: HarnessModelSelection,
  models: ReadonlyArray<ModelOption>,
  catalogLoadedForSelection: boolean,
  policy: ToolbarSurfacePolicy,
): string {
  if (
    (policy.purpose === "setting" || policy.holdsModel) &&
    selection.modelSlug.length > 0
  ) {
    return selection.modelSlug;
  }
  return resolveModelSlug(
    selection.harnessId,
    selection.modelSlug,
    models,
    catalogLoadedForSelection,
  );
}

// The selection a store presents before its model slug resolves.
//
// A `"run"` store is about to launch, so if the active provider is unavailable
// (disabled in Settings, or its CLI can't launch) it presents the first
// eligible one instead, so a hidden/disabled provider is never shown as
// selected or sent.
//
// A `"setting"` store presents the stored provider as it is, runnable or not:
// the surface explains what is wrong with it instead of swapping it out.
function presentedHarnessSelection(
  selection: HarnessModelSelection,
  catalog: ComposerToolbarCatalog,
  { purpose, account, accountChosen }: ToolbarSurfacePolicy,
  previous: ComposerToolbarDerived | null,
): HarnessModelSelection {
  if (purpose === "setting") return selection;
  const available = effectiveSelectionFromHarnesses(
    selection,
    catalog.harnesses,
    catalog.keepsUnavailablePick,
  );
  if (available.harnessId === "traycer") {
    const profileId =
      catalog.traycerAccounts?.sentPayer ??
      presentedTraycerAccount(
        available.profileId,
        catalog,
        accountChosen,
        previous?.selection ?? null,
      );
    return profileId === available.profileId
      ? available
      : { ...available, profileId };
  }
  return !catalog.newBotPack?.pending &&
    account !== null &&
    catalog.defaultsSignedOutAccount === true &&
    catalog.hostId === account.hostId &&
    available.harnessId === account.harnessId &&
    available.profileId !== account.profileId
    ? { ...available, profileId: account.profileId }
    : available;
}

/**
 * The account this composer's Traycer chat names of its own; `null` while it
 * shows the one that pays by default.
 */
export function ownTraycerProfileId(
  state: Pick<ComposerToolbarState, "values" | "selection">,
): string | null {
  const { selection } = state;
  const own = state.values.selection;
  return selection.harnessId === "traycer" &&
    own.harnessId === "traycer" &&
    own.profileId === selection.profileId
    ? own.profileId
    : null;
}

/**
 * The account a Traycer turn is shown with and paid from. One the selection
 * names stays, usable or not: only the person moves a chat to another. A new
 * chat's account nobody picked gives way to the default once it cannot pay.
 * While the accounts load, the one on screen stays there and Send waits.
 */
function presentedTraycerAccount(
  profileId: string | null,
  catalog: ComposerToolbarCatalog,
  accountChosen: boolean,
  shown: HarnessModelSelection | null,
): string | null {
  const accounts = catalog.traycerAccounts;
  const replaceable =
    catalog.defaultsSignedOutAccount === true && !accountChosen;
  switch (accounts?.kind) {
    case undefined:
      return profileId;
    case "pending":
      return (
        profileId ?? (shown?.harnessId === "traycer" ? shown.profileId : null)
      );
    case "older":
      return replaceable ? null : profileId;
    case "listed":
      return profileId === null ||
        (replaceable &&
          !accounts.rows.some((row) => row.profileId === profileId))
        ? accounts.defaultId
        : profileId;
  }
}

function hasReadyAuthStatus(harness: HarnessOption): boolean {
  return (
    harness.authStatus === "authenticated" ||
    harness.authStatus === "configured"
  );
}

function effectiveSelectionFromHarnesses(
  selection: HarnessModelSelection,
  harnesses: ReadonlyArray<HarnessOption> | undefined,
  keepsUnavailablePick: boolean,
): HarnessModelSelection {
  if (harnesses === undefined) return selection;
  if (keepsUnavailablePick) return selection;
  let firstReadyAuth: HarnessOption | null = null;
  let firstNotSignedOut: HarnessOption | null = null;
  let firstEligible: HarnessOption | null = null;
  for (const harness of sortGuiHarnessesByProviderOrder(harnesses)) {
    // A harness whose availability probe is still in flight is NOT yet known to
    // be unavailable. Keep the user's selection on it rather than rerouting to
    // whichever provider settled first - otherwise a cold boot flickers the
    // composer and, mid-probe, a Send would dispatch the turn on the wrong
    // harness. The send gate blocks on the
    // unresolved (empty) model slug until the probe settles, so a pending
    // selection can't actually launch.
    if (harness.id === selection.harnessId && harness.availabilityPending) {
      return selection;
    }
    if (!harness.available) continue;
    if (hasReadyAuthStatus(harness)) {
      firstReadyAuth ??= harness;
    }
    if (!isHarnessRowSignedOut(harness)) {
      firstNotSignedOut ??= harness;
    }
    firstEligible ??= harness;
    if (harness.id === selection.harnessId) return selection;
  }
  const fallback = firstReadyAuth ?? firstNotSignedOut ?? firstEligible;
  if (fallback === null) return selection;
  // A forced surface reroute switches provider entirely - the old selection's
  // profile belongs to the harness being rerouted OFF of, so it never carries
  // over onto the new one.
  return { harnessId: fallback.id, modelSlug: "", profileId: null };
}

// Only the catalog that belongs to this choice can name its engine or
// authorize a retry. A user's pick changes before the next catalog push.
export function currentNewBotPack(
  state: ComposerToolbarState,
  hostId: string | null,
): NewBotPack | null {
  const { catalog, selection } = state;
  return catalog.hostId === hostId &&
    catalogMatchesSelection(catalog, selection)
    ? (catalog.newBotPack ?? null)
    : null;
}

// An annotation may finish after reconnect invalidated the launch.
export function stillReadyAfterCapture(
  before: ComposerToolbarState,
  now: ComposerToolbarState,
) {
  if (now.checkingNewBot || now.catalog.waitingForPack) return false;
  if (!before.catalog.newBotPack && !now.catalog.newBotPack) return true;
  return (
    before.catalog.hostId === now.catalog.hostId &&
    before.catalog.newBotPack?.line === now.catalog.newBotPack?.line &&
    sameShownPick(before.selection, now.selection)
  );
}
