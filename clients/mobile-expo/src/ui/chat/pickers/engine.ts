import { QueryObserver } from "@tanstack/react-query";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  DEFAULT_PERMISSION,
  findSelectedModel,
  type ModelOption,
} from "@/components/home/data/landing-options";
import {
  providerPackBlocksExecution,
  providerPackPreparingByHarnessId,
  type ProviderPackPreparing,
} from "@/components/providers/provider-pack-readiness";
import { removedProfilesForProvider } from "@/components/providers/provider-profile-model";
import {
  chatRunSettingsSeedKey,
  permissionFromChatRunSettings,
  reasoningFromChatRunSettings,
  selectionFromChatRunSettings,
  serviceTierFromChatRunSettings,
} from "@/lib/composer/chat-run-settings";
import {
  accountOnList,
  resolveSeededProfileId,
} from "@/lib/composer/resolve-seeded-profile-id";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import {
  hiddenModelProvidersForHarness,
  modelProviderGroupId,
  providersListReportsHiddenModelProviders,
  withoutHiddenModelProviders,
} from "@/lib/providers/provider-hidden-model-providers";
import { queryClient } from "@/lib/query-client";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  createComposerToolbarStore,
  launchSettingsPending,
  settingsFromDerived,
  type ComposerToolbarStore,
  type ComposerToolbarValues,
} from "@/stores/composer/composer-toolbar-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import type { ComputerClient } from "../../../client";
import {
  harnessesQuery,
  modelsOf,
  type ModelSource,
  providersQuery,
  watchProviders,
  type Answer,
  type Remote,
} from "./catalog";
import { defaultAccount, type Lists } from "./default-account";

export type RunTarget =
  | {
      readonly kind: "chat";
      readonly epicId: string;
      readonly chatId: string;
      /** What the open chat's connection can carry. Null until it is open. */
      readonly line: {
        readonly auto: boolean;
        readonly ultracode: boolean;
      } | null;
    }
  | {
      readonly kind: "new";
      /** The task the new chat joins, or null for a new task. */
      readonly epicId: string | null;
      readonly draftKey: string;
    };

export interface RunChange {
  /** What the next message runs with. */
  readonly settings: ChatRunSettings;
  /** The person's own choice. It differs while a default stands in for it. */
  readonly remembered: ChatRunSettings;
  readonly accountChosen: boolean;
}

export interface RunInput {
  readonly computer: ComputerClient;
  readonly target: RunTarget;
  /** The chat's or draft's own settings. Null starts from the last used. */
  readonly settings: ChatRunSettings | null;
  /** The chat has settings and they have not arrived. */
  readonly settingsPending: boolean;
  readonly accountChosen: boolean;
  /** False while the screen is covered: nothing is read or watched. */
  readonly active: boolean;
  /**
   * The run waits for a sandbox: one picked for a new chat, or the chat's own
   * one asleep. No list here speaks for it, so the pick stays as it is.
   */
  readonly sandbox?: "staged" | "resting" | null;
  /** Runs after a person's change, never for a seed or a catalog. */
  readonly onSettings: (change: RunChange) => void;
}

export interface EngineInput extends RunInput {
  /** What a chat without settings takes over from another chat. */
  readonly inherited: ChatRunSettings | null;
  /** The OpenCode version the open chat runs on. */
  readonly opencodeLine: OpencodeLine | null;
}

/** Where a run goes, and what its controls may show yet. */
export interface RunScope {
  readonly remote: Remote | null;
  readonly target: RunTarget;
  readonly pending: boolean;
  /** The settings are the chat's own, not a default. */
  readonly authoritative: boolean;
  readonly models: ModelSource;
  /** The computer's lists say nothing about whether this run can start. */
  readonly awaitsSandbox: boolean;
}

/** One message field's agent, account, model and permissions. */
export interface Run {
  readonly store: ComposerToolbarStore;
  readonly scope: StoreApi<RunScope>;
  /** What a send uses now, or null while the model is not known. */
  read(): ChatRunSettings | null;
}

interface Seed {
  readonly key: string;
  readonly settings: ChatRunSettings | null;
  readonly values: ComposerToolbarValues;
  readonly authoritative: boolean;
}

export interface Engine {
  readonly run: Run;
  update(input: EngineInput): void;
  start(): () => void;
}

const NO_MODELS: readonly ModelOption[] = [];

export function createEngine(first: EngineInput): Engine {
  let input = first;
  let seed = seedOf(first, null);
  const store = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: seed.key,
    values: seed.values,
    onSettingsChange: emit,
    hostId: first.computer.remote?.hostId ?? null,
    ...lineOf(first),
    defaultsSignedOutAccount: isUnwritten(first),
  });
  store.getState().setAccountChosen(accountChosenIn(first));
  // A pick kept for a sandbox belongs to the draft, not to this computer.
  store.setState({
    onShownPickKept: (settings) =>
      input.onSettings({
        settings,
        remembered: settings,
        accountChosen: store.getState().accountChosen,
      }),
  });
  const scope = createStore<RunScope>(() => scopeOf(first, seed));

  // The agents whose install blocked them, and those it has just freed. A
  // freed one stays picked until a harness list read after that answers.
  let blocked: ReadonlySet<GuiHarnessId> = new Set();
  let freed: ReadonlySet<GuiHarnessId> = new Set();
  let models: QueryObserver<Answer<"agent.gui.listModels">> | null = null;

  const preparingOf = remember(
    (
      list: ProvidersListResponse | undefined,
      line: OpencodeLine | null,
    ): ReadonlyMap<GuiHarnessId, ProviderPackPreparing> =>
      providerPackPreparingByHarnessId(list?.providers ?? [], line),
  );
  const shownModels = remember(
    (
      all: readonly ModelOption[],
      list: ProvidersListResponse | undefined,
      harnessId: GuiHarnessId,
      kept: ModelOption | null,
    ) =>
      withoutHiddenModelProviders(
        all,
        hiddenModelProvidersForHarness(list?.providers, harnessId),
        kept,
      ),
  );

  function emit(remembered: ChatRunSettings): void {
    const state = store.getState();
    const { hostId } = state.catalog;
    if (state.selectionCatalogConfirmed) {
      const memory = useComposerHarnessMemoryStore.getState();
      if (state.catalog.defaultsSignedOutAccount && !state.accountChosen)
        memory.recordModelSelection(hostId, remembered);
      else memory.record(hostId, remembered);
    }
    const last = useComposerRunSettingsStore.getState();
    const { target } = input;
    if (target.kind === "chat")
      last.setEpicRunSettings(target.epicId, hostId, remembered, Date.now());
    else last.setGlobalRunSettings(hostId, remembered, Date.now());
    input.onSettings({
      settings:
        remembered.profileId === state.selection.profileId
          ? remembered
          : settingsFromDerived(state),
      remembered,
      accountChosen: state.accountChosen,
    });
  }

  function listsNow(remote: Remote | null): Lists {
    const providers = queryClient.getQueryState(
      providersQuery(remote).queryKey,
    );
    const harnesses = queryClient.getQueryState(
      harnessesQuery(remote).queryKey,
    );
    return {
      hostId: remote?.hostId ?? null,
      providers: providers?.data,
      providersAt: providers?.dataUpdatedAt ?? 0,
      harnesses: harnesses?.data?.harnesses,
      harnessesAt: harnesses?.dataUpdatedAt ?? 0,
    };
  }

  /** Brings the store in step with what the computer has answered. */
  function push(): void {
    const { remote } = scope.getState();
    const lists = listsNow(remote);
    // A new list can move the selection to another agent or account, whose
    // own models are then the ones to resolve against.
    for (let pass = 0; pass < 4; pass += 1) {
      const before = store.getState().selection;
      followSeed(lists);
      followDefaultAccount(lists);
      pushCatalog(scope.getState(), lists);
      const after = store.getState().selection;
      if (
        before.harnessId === after.harnessId &&
        before.profileId === after.profileId
      )
        return;
    }
  }

  function followSeed({ hostId, providers }: Lists): void {
    const state = store.getState();
    state.applySeed(seed.key, seed.values);
    if (seed.settings === null) return;
    const at = (harnessId: GuiHarnessId) => {
      const providerId = providerCliIdForHarness(harnessId);
      return {
        profiles: providers?.providers.find(
          (entry) => entry.providerId === providerId,
        )?.profiles,
        removed: removedProfilesForProvider(providers, providerId),
        settled: providerId !== null && providers !== undefined,
      };
    };
    const own = seed.settings.profileId ?? null;
    const listed = at(seed.settings.harnessId);
    const held = store.getState().values.selection;
    const heldList = at(held.harnessId);
    state.followSeedProfile(
      seed.key,
      hostId,
      seed.authoritative
        ? own
        : resolveSeededProfileId(
            own,
            listed.profiles,
            listed.removed,
            listed.settled,
          ),
      {
        account: held,
        onList: accountOnList(
          held.profileId,
          heldList.profiles,
          heldList.removed,
          heldList.settled,
        ),
      },
    );
  }

  function followDefaultAccount(lists: Lists): void {
    const { selection, values, accountChosen, setDefaultAccount } =
      store.getState();
    const { harnessId } = selection;
    const profileId =
      isUnwritten(input) && !accountChosen
        ? defaultAccount(
            lists,
            harnessId,
            values.selection.harnessId === harnessId
              ? values.selection.profileId
              : null,
          )
        : undefined;
    setDefaultAccount(
      profileId === undefined || lists.hostId === null
        ? null
        : { hostId: lists.hostId, harnessId, profileId },
    );
  }

  function pushCatalog(
    { remote, models: source, pending }: RunScope,
    lists: Lists,
  ): void {
    const state = store.getState();
    const { harnessId, profileId } = state.selection;
    const options = modelsOf(source, harnessId, profileId);
    models?.setOptions({ ...options, enabled: !pending });
    const read = queryClient.getQueryState(options.queryKey);
    const all = read?.data?.models;
    // Until the provider list says which groups are hidden, a grouped catalog
    // would confirm a default that may turn out to be one of them.
    const groupsUnknown =
      lists.providers === undefined &&
      remote !== null &&
      providersListReportsHiddenModelProviders(
        remote.unaryVersion("providers.list"),
      ) &&
      queryClient.getQueryState(providersQuery(remote).queryKey)?.status !==
        "error" &&
      all?.some((model) => modelProviderGroupId(model) !== null) === true;
    const raw = state.values.selection;
    const own =
      seed.authoritative && raw.modelSlug.length > 0 && all !== undefined
        ? findSelectedModel(all, raw)
        : null;
    const picked = raw.harnessId;
    const installing = followInstalls(remote, lists);
    const downloading = installing.get(picked)?.kind === "downloading";
    const sandboxRunTarget = input.sandbox ?? null;
    if (
      state.pickDownloading !== downloading ||
      state.sandboxRunTarget !== sandboxRunTarget
    )
      store.setState({
        pickDownloading: downloading,
        sandboxRunTarget,
        stageKeepsShownPick: sandboxRunTarget === "staged",
      });
    state.setCatalog({
      hostId: lists.hostId,
      harnesses: lists.harnesses,
      modelsHarnessId: harnessId,
      modelsProfileId: profileId,
      models: groupsUnknown
        ? NO_MODELS
        : shownModels(all ?? NO_MODELS, lists.providers, harnessId, own),
      modelsLoaded: all !== undefined && !groupsUnknown,
      modelsFailed: read?.status === "error" && all === undefined,
      ...lineOf(input),
      keepsUnavailablePick:
        sandboxRunTarget !== null || downloading || freed.has(picked),
      defaultsSignedOutAccount: isUnwritten(input),
    });
  }

  function followInstalls(
    remote: Remote | null,
    lists: Lists,
  ): ReadonlyMap<GuiHarnessId, ProviderPackPreparing> {
    const installing = new Map(
      [...preparingOf(lists.providers, input.opencodeLine)].filter(
        ([, preparing]) => providerPackBlocksExecution(preparing),
      ),
    );
    if (lists.providers === undefined) return installing;
    const ended = [...blocked].filter((id) => !installing.has(id));
    blocked = new Set(installing.keys());
    if (ended.length === 0) return installing;
    freed = new Set([...freed, ...ended]);
    void queryClient
      .refetchQueries({ queryKey: harnessesQuery(remote).queryKey })
      .then(() => {
        freed = new Set();
        push();
      });
    return installing;
  }

  return {
    run: {
      store,
      scope,
      read: () => {
        const state = store.getState();
        if (scope.getState().pending || launchSettingsPending(state, true))
          return null;
        const settings = settingsFromDerived(state);
        return settings.model.length === 0 ? null : settings;
      },
    },
    update: (next) => {
      const previous = input;
      input = next;
      if (
        next.computer === previous.computer &&
        next.settings === previous.settings &&
        next.inherited === previous.inherited &&
        next.sandbox === previous.sandbox &&
        next.opencodeLine === previous.opencodeLine &&
        next.settingsPending === previous.settingsPending &&
        next.accountChosen === previous.accountChosen &&
        sameTarget(next.target, previous.target)
      )
        return;
      const moved =
        next.computer !== previous.computer ||
        idOf(next.target) !== idOf(previous.target);
      if (next.computer !== previous.computer) {
        blocked = new Set();
        freed = new Set();
      }
      seed = seedOf(next, moved ? null : seed);
      scope.setState(scopeOf(next, seed));
      push();
      const chosen = accountChosenIn(next);
      if (moved || chosen !== accountChosenIn(previous)) {
        store.getState().setAccountChosen(chosen);
        push();
      }
    },
    start: () => {
      const { remote, models: source, pending } = scope.getState();
      const { harnessId, profileId } = store.getState().selection;
      models = new QueryObserver(queryClient, {
        ...modelsOf(source, harnessId, profileId),
        enabled: !pending,
      });
      const stops = [
        new QueryObserver(queryClient, harnessesQuery(remote)).subscribe(push),
        new QueryObserver(queryClient, providersQuery(remote)).subscribe(push),
        models.subscribe(push),
        // A pick can move the selection with no new answer from the computer.
        store.subscribe((state, before) => {
          if (
            state.selection.harnessId !== before.selection.harnessId ||
            state.selection.profileId !== before.selection.profileId ||
            state.accountChosen !== before.accountChosen
          )
            push();
        }),
        ...(remote === null ? [] : [watchProviders(remote)]),
      ];
      push();
      return () => {
        for (const stop of stops) stop();
        models = null;
      };
    },
  };
}

/** Nobody has sent here or changed a setting yet. */
function isUnwritten({ target, settings, settingsPending }: RunInput) {
  return target.kind === "new" || (settings === null && !settingsPending);
}

function accountChosenIn(input: RunInput): boolean {
  return (
    input.accountChosen && (input.target.kind === "new" || !isUnwritten(input))
  );
}

function idOf(target: RunTarget): string {
  return target.kind === "chat" ? target.chatId : target.draftKey;
}

function sameTarget(a: RunTarget, b: RunTarget): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || idOf(a) !== idOf(b) || a.epicId !== b.epicId)
    return false;
  return a.kind === "new" || b.kind === "new"
    ? true
    : a.line?.auto === b.line?.auto && a.line?.ultracode === b.line?.ultracode;
}

function scopeOf(input: EngineInput, seed: Seed): RunScope {
  const { computer, opencodeLine } = input;
  const awaitsSandbox = (input.sandbox ?? null) !== null;
  return {
    awaitsSandbox,
    models: {
      remote: computer.remote,
      line: opencodeLine,
      cloud: awaitsSandbox ? (computer.accountReads ?? null) : null,
    },
    remote: computer.remote,
    target: input.target,
    pending: input.settingsPending && input.settings === null,
    authoritative: seed.authoritative,
  };
}

function lineOf({ computer, target }: RunInput) {
  if (target.kind === "chat")
    return {
      chatLineCarriesAutoMode: target.line?.auto ?? null,
      ultracodeCarried: target.line?.ultracode ?? false,
    };
  const version = computer.remote?.unaryVersion(
    target.epicId === null ? "epic.create" : "epic.createChat",
  );
  return {
    chatLineCarriesAutoMode: null,
    ultracodeCarried:
      version !== null &&
      version !== undefined &&
      version.major === 1 &&
      version.minor >= 4,
  };
}

/**
 * The settings a field starts from. Without its own it takes what it inherits,
 * then the task's last run, then this computer's, then the defaults in
 * Settings, and keeps that answer: later runs elsewhere do not move a field the
 * person is using.
 */
function seedOf(input: EngineInput, previous: Seed | null): Seed {
  const { computer, target, inherited } = input;
  const settings = input.settings ?? inherited;
  const hostId = computer.remote?.hostId ?? null;
  if (settings === null && previous !== null) return previous;
  const last = useComposerRunSettingsStore.getState();
  const from =
    settings ??
    (target.epicId === null
      ? null
      : last.getEpicRunSettings(target.epicId, hostId)) ??
    last.getGlobalRunSettings(hostId);
  return {
    key: JSON.stringify([
      idOf(target),
      hostId,
      settings === null ? "last used" : chatRunSettingsSeedKey(settings),
    ]),
    settings: from,
    values: valuesOf(from),
    authoritative: input.settings !== null && target.kind === "chat",
  };
}

function valuesOf(settings: ChatRunSettings | null): ComposerToolbarValues {
  if (settings !== null)
    return {
      permission: permissionFromChatRunSettings(settings),
      selection: selectionFromChatRunSettings(settings),
      reasoning: reasoningFromChatRunSettings(settings),
      serviceTier: serviceTierFromChatRunSettings(settings),
      ultracode: settings.ultracode,
    };
  const defaults = useSettingsStore.getState();
  return {
    permission: defaults.defaultPermission ?? DEFAULT_PERMISSION,
    selection: defaults.defaultSelection,
    reasoning: defaults.defaultReasoning,
    serviceTier: defaults.defaultServiceTier,
    ultracode: false,
  };
}

/** Keeps the last answer, so an unchanged input gives an unchanged array. */
function remember<Args extends readonly unknown[], Value>(
  make: (...args: Args) => Value,
): (...args: Args) => Value {
  let last: { readonly args: Args; readonly value: Value } | null = null;
  return (...args) => {
    if (last === null || last.args.some((arg, i) => !Object.is(arg, args[i])))
      last = { args, value: make(...args) };
    return last.value;
  };
}
