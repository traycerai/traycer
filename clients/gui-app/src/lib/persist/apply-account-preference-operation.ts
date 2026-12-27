import {
  accountPreferenceOperationRoute,
  isAccountPreferenceOperation,
  type AccountPreferenceOperation,
} from "@traycer-clients/shared/account-preference-operations";
import {
  applyPreferenceEdit,
  isFieldRecord,
  type PreferenceEdit,
  type PreferenceFieldRecord,
  type PreferenceFieldValue,
  type PreferenceOperationOutcome,
} from "@traycer-clients/shared/preference-field-edits";
import {
  COMPOSER_HARNESS_MEMORY_CAP,
  harnessModelKey,
} from "@/stores/composer/composer-harness-memory-persisted";
import {
  COMPOSER_RUN_SETTINGS_EPIC_CAP,
  epicHostKey,
  hostIdOfKey,
} from "@/stores/composer/composer-run-settings-persisted";
import {
  copyWorktreeIntent,
  folderIntentForMemory,
  parseEpicIntentEntries,
  parseFolderIntentEntries,
  purgeBucket,
  WORKTREE_INTENT_MEMORY_EPIC_CAP,
  WORKTREE_INTENT_MEMORY_FOLDER_CAP,
} from "@/stores/worktree/worktree-intent-memory-persisted";
import { cappedByUpdatedAt } from "@/lib/bounded-record";
import { migratePreferenceState } from "./preference-migrations";
import {
  applyStagingStateOperation,
  isStagingOperation,
  type StagingOperation,
  type StagingStateOutcome,
} from "@/stores/worktree/worktree-intent-staging-persisted";
import { isWindowComposerSurfaceKey } from "@/stores/host/surface-host-key";
import { jsonValuesEqual } from "@/lib/json-values-equal";

type RunOperation = Extract<
  AccountPreferenceOperation,
  { kind: "run-global" | "run-epic" | "run-clear" | "run-draft" }
>;
type HarnessOperation = Extract<
  AccountPreferenceOperation,
  { kind: "harness-profile" | "harness-explicit-profile" | "harness-model" }
>;
type WorktreeOperation = Extract<
  AccountPreferenceOperation,
  {
    kind:
      | "worktree-folder"
      | "worktree-epic"
      | "worktree-clear-epics"
      | "worktree-purge";
  }
>;

function cappedIntentEntries<T extends PreferenceFieldValue>(
  entries: Record<string, { readonly intent: T; readonly updatedAt: number }>,
  cap: number,
): PreferenceFieldRecord {
  return Object.fromEntries(
    Object.entries(cappedByUpdatedAt(entries, cap)).map(([key, entry]) => [
      key,
      { ...entry },
    ]),
  );
}

function objectField(
  value: PreferenceFieldValue | undefined,
): PreferenceFieldRecord {
  return isFieldRecord(value) ? value : {};
}

function forKeys(
  map: PreferenceFieldRecord,
  keep: (key: string) => boolean,
): PreferenceFieldRecord {
  return Object.fromEntries(Object.entries(map).filter(([key]) => keep(key)));
}

function byRecency(
  entries: PreferenceFieldRecord,
  cap: number,
): PreferenceFieldRecord {
  const timestamp = (entry: PreferenceFieldValue): number =>
    isFieldRecord(entry) && typeof entry.updatedAt === "number"
      ? entry.updatedAt
      : 0;
  return Object.fromEntries(
    Object.entries(entries)
      .sort(([, a], [, b]) => timestamp(b) - timestamp(a))
      .slice(0, cap),
  );
}

function keepCappedEpics(
  epics: PreferenceFieldRecord,
  hostId: string,
): PreferenceFieldRecord {
  const own = (key: string): boolean => hostIdOfKey(key) === hostId;
  return {
    ...forKeys(epics, (key) => !own(key)),
    ...byRecency(forKeys(epics, own), COMPOSER_RUN_SETTINGS_EPIC_CAP),
  };
}

function clearRunEpics(
  state: PreferenceFieldRecord,
  operation: Extract<RunOperation, { kind: "run-clear" }>,
): PreferenceFieldRecord {
  const legacyEpics = objectField(state.legacyEpicRunSettingsByEpicId);
  const epics = objectField(state.epicRunSettingsByEpicHost);
  const removed = new Set(operation.epicIds);
  const keep = (key: string): boolean => {
    const split = key.indexOf(" ");
    return !removed.has(split === -1 ? key : key.slice(0, split));
  };
  const { hostId } = operation;
  if (hostId === null) {
    return {
      ...state,
      epicRunSettingsByEpicHost: forKeys(epics, keep),
      legacyEpicRunSettingsByEpicId: forKeys(
        legacyEpics,
        (id) => !removed.has(id),
      ),
    };
  }
  const global = objectField(state.globalLastRunSettingsByHostId);
  const legacyGlobal = state.legacyGlobalLastRunSettings;
  const adopted = Object.fromEntries(
    Object.entries(legacyEpics).map(([id, entry]) => [
      epicHostKey(id, hostId),
      entry,
    ]),
  );
  return {
    ...state,
    globalLastRunSettingsByHostId:
      isFieldRecord(legacyGlobal) && !Object.hasOwn(global, hostId)
        ? { ...global, [hostId]: legacyGlobal }
        : global,
    epicRunSettingsByEpicHost: keepCappedEpics(
      forKeys(
        { ...adopted, ...epics },
        (key) => hostIdOfKey(key) !== hostId || keep(key),
      ),
      hostId,
    ),
    legacyGlobalLastRunSettings: null,
    legacyEpicRunSettingsByEpicId: {},
  };
}

function applyRunOperation(
  state: PreferenceFieldRecord,
  operation: RunOperation,
): PreferenceFieldRecord {
  if (operation.kind === "run-draft") {
    // An edit held through a failed read must defer to the recovered pick.
    const picks = objectField(state.landingRunSettingsByDraftId);
    if (operation.onlyIfMissing && Object.hasOwn(picks, operation.draftKey))
      return state;
    return {
      ...state,
      landingRunSettingsByDraftId: {
        ...picks,
        [operation.draftKey]: {
          settings: { ...operation.settings },
          followsDefault: operation.followsDefault,
        },
      },
    };
  }
  if (operation.kind === "run-clear") return clearRunEpics(state, operation);
  const { hostId } = operation;
  const settings = { ...operation.settings, ultracode: false };
  if (operation.kind === "run-global") {
    return {
      ...state,
      globalLastRunSettingsByHostId: {
        ...objectField(state.globalLastRunSettingsByHostId),
        [hostId]: settings,
      },
    };
  }
  const entries = objectField(state.epicRunSettingsByEpicHost);
  const key = epicHostKey(operation.epicId, hostId);
  if (jsonValuesEqual(objectField(entries[key]).settings, settings))
    return state;
  const epics = {
    ...entries,
    [key]: {
      settings,
      updatedAt: operation.updatedAt,
    },
  };
  return {
    ...state,
    epicRunSettingsByEpicHost: keepCappedEpics(epics, hostId),
  };
}

function applyHarnessOperation(
  state: PreferenceFieldRecord,
  operation: HarnessOperation,
): PreferenceFieldRecord {
  if (operation.kind === "harness-explicit-profile") {
    return {
      ...state,
      lastExplicitProfileByHarness: {
        ...objectField(state.lastExplicitProfileByHarness),
        [operation.harnessId]: operation.profileId,
      },
    };
  }
  const { hostId } = operation;
  const byHost = objectField(state.byHost);
  const existing = objectField(
    Object.hasOwn(byHost, hostId) ? byHost[hostId] : undefined,
  );
  const bucket = {
    lastProfileByHarness: {},
    lastModelByHarness: {},
    effortByHarnessModel: {},
    ...existing,
  };
  if (operation.kind === "harness-profile") {
    return {
      ...state,
      byHost: {
        ...byHost,
        [hostId]: {
          ...bucket,
          lastProfileByHarness: {
            ...objectField(bucket.lastProfileByHarness),
            [operation.harnessId]: operation.profileId,
          },
        },
      },
    };
  }
  const { harnessId, model, reasoningEffort, serviceTier } = operation.settings;
  const entries = objectField(bucket.effortByHarnessModel);
  const key = harnessModelKey(harnessId, model);
  const remembered = objectField(entries[key]);
  if (
    objectField(bucket.lastModelByHarness)[harnessId] === model &&
    remembered.reasoningEffort === reasoningEffort &&
    remembered.serviceTier === serviceTier
  )
    return state;
  const effort = byRecency(
    {
      ...entries,
      [key]: {
        reasoningEffort,
        serviceTier,
        updatedAt: operation.updatedAt,
      },
    },
    COMPOSER_HARNESS_MEMORY_CAP,
  );
  return {
    ...state,
    byHost: {
      ...byHost,
      [hostId]: {
        ...bucket,
        lastModelByHarness: {
          ...objectField(bucket.lastModelByHarness),
          [harnessId]: model,
        },
        effortByHarnessModel: effort,
      },
    },
  };
}

function clearWorktreeEpics(
  state: PreferenceFieldRecord,
  epicIds: readonly string[],
): PreferenceFieldRecord {
  const dropped = new Set(epicIds);
  const keep = (id: string): boolean => !dropped.has(id);
  const byHost = Object.fromEntries(
    Object.entries(objectField(state.byHost)).map(([hostId, raw]) => {
      const bucket = objectField(raw);
      return [
        hostId,
        {
          ...bucket,
          epicIntentByEpicId: forKeys(
            objectField(bucket.epicIntentByEpicId),
            keep,
          ),
        },
      ];
    }),
  );
  return {
    ...state,
    byHost,
    legacyEpicIntentByEpicId: forKeys(
      objectField(state.legacyEpicIntentByEpicId),
      keep,
    ),
  };
}

function applyWorktreeOperation(
  state: PreferenceFieldRecord,
  operation: WorktreeOperation,
): PreferenceFieldRecord {
  if (operation.kind === "worktree-clear-epics")
    return clearWorktreeEpics(state, operation.epicIds);
  const { hostId } = operation;
  const byHost = objectField(state.byHost);
  const existing = objectField(
    Object.hasOwn(byHost, hostId) ? byHost[hostId] : undefined,
  );
  const folders = {
    ...parseFolderIntentEntries(state.legacyFolderIntentByPath),
    ...parseFolderIntentEntries(existing.folderIntentByPath),
  };
  const epics = {
    ...parseEpicIntentEntries(state.legacyEpicIntentByEpicId),
    ...parseEpicIntentEntries(existing.epicIntentByEpicId),
  };
  let bucket = { folderIntentByPath: folders, epicIntentByEpicId: epics };
  if (operation.kind === "worktree-folder") {
    const path = operation.intent.workspacePath;
    const intent = folderIntentForMemory(operation.intent);
    if (!jsonValuesEqual(folders[path]?.intent, intent))
      Object.defineProperty(folders, path, {
        value: { intent, updatedAt: operation.updatedAt },
        enumerable: true,
      });
  } else if (operation.kind === "worktree-epic") {
    const intent = copyWorktreeIntent(operation.intent);
    if (!jsonValuesEqual(epics[operation.epicId]?.intent, intent))
      Object.defineProperty(epics, operation.epicId, {
        value: { intent, updatedAt: operation.updatedAt },
        enumerable: true,
      });
  } else {
    bucket = {
      ...purgeBucket(bucket, {
        worktreePaths: new Set(operation.paths),
        branches: operation.branches,
      }),
    };
  }
  const folderIntentByPath = cappedIntentEntries(
    bucket.folderIntentByPath,
    WORKTREE_INTENT_MEMORY_FOLDER_CAP,
  );
  const epicIntentByEpicId = cappedIntentEntries(
    bucket.epicIntentByEpicId,
    WORKTREE_INTENT_MEMORY_EPIC_CAP,
  );
  const hasEntries =
    Object.keys(folderIntentByPath).length > 0 ||
    Object.keys(epicIntentByEpicId).length > 0;
  return {
    ...state,
    byHost:
      hasEntries || Object.hasOwn(byHost, hostId)
        ? { ...byHost, [hostId]: { folderIntentByPath, epicIntentByEpicId } }
        : byHost,
    legacyFolderIntentByPath: {},
    legacyEpicIntentByEpicId: {},
  };
}

type SurfacePinOperation = Extract<
  AccountPreferenceOperation,
  { kind: `pin-${string}` }
>;

function applySurfacePinOperation(
  state: PreferenceFieldRecord,
  operation: SurfacePinOperation,
): PreferenceFieldRecord {
  const selections = isFieldRecord(state.selections) ? state.selections : {};
  switch (operation.kind) {
    case "pin-set": {
      if (
        Object.hasOwn(selections, operation.surfaceKey)
          ? selections[operation.surfaceKey] === operation.hostId
          : operation.hostId === null
      )
        return state;
      if (operation.hostId !== null)
        return {
          ...state,
          selections: {
            ...selections,
            [operation.surfaceKey]: operation.hostId,
          },
        };
      const next = { ...selections };
      delete next[operation.surfaceKey];
      return { ...state, selections: next };
    }
    case "pin-latch":
      if (Object.hasOwn(selections, operation.surfaceKey)) return state;
      return {
        ...state,
        selections: { ...selections, [operation.surfaceKey]: operation.hostId },
      };
    case "pin-move": {
      if (
        !Object.hasOwn(selections, operation.fromKey) ||
        selections[operation.fromKey] !== operation.hostId ||
        Object.hasOwn(selections, operation.toKey)
      )
        return state;
      const next = { ...selections, [operation.toKey]: operation.hostId };
      delete next[operation.fromKey];
      return { ...state, selections: next };
    }
    case "pin-prune": {
      const kept = Object.entries(selections).filter(
        ([surfaceKey, hostId]) =>
          hostId !== operation.hostId || isWindowComposerSurfaceKey(surfaceKey),
      );
      if (kept.length === Object.keys(selections).length) return state;
      return { ...state, selections: Object.fromEntries(kept) };
    }
  }
}

function applyOperation(
  state: PreferenceFieldRecord,
  operation: AccountPreferenceOperation,
): StagingStateOutcome {
  if (isStagingOperation(operation))
    return applyStagingStateOperation(state, operation);
  if (operation.kind === "run-release-draft-profile") {
    // A computer change may race a recovered pick or another window's edit.
    // Only the live automatic account belongs to the previous computer.
    const picks = objectField(state.landingRunSettingsByDraftId);
    const pick = objectField(picks[operation.draftKey]);
    const settings = objectField(pick.settings);
    if (pick.followsDefault !== true || typeof settings.profileId !== "string")
      return { kind: "unchanged" };
    return {
      kind: "applied",
      state: {
        ...state,
        landingRunSettingsByDraftId: {
          ...picks,
          [operation.draftKey]: {
            ...pick,
            settings: { ...settings, profileId: null },
          },
        },
      },
    };
  }
  return { kind: "applied", state: applyRecordOperation(state, operation) };
}

function applyRecordOperation(
  state: PreferenceFieldRecord,
  operation: Exclude<
    AccountPreferenceOperation,
    StagingOperation | { kind: "run-release-draft-profile" }
  >,
): PreferenceFieldRecord {
  switch (operation.kind) {
    case "pin-set":
    case "pin-latch":
    case "pin-move":
    case "pin-prune":
      return applySurfacePinOperation(state, operation);
    case "run-draft":
    case "run-global":
    case "run-epic":
    case "run-clear":
      return applyRunOperation(state, operation);
    case "harness-profile":
    case "harness-explicit-profile":
    case "harness-model":
      return applyHarnessOperation(state, operation);
    case "worktree-folder":
    case "worktree-epic":
    case "worktree-clear-epics":
    case "worktree-purge":
      return applyWorktreeOperation(state, operation);
  }
}

/**
 * What an account operation does to the live record. An operation for a
 * record of a newer version leaves it alone.
 */
export function applyAccountPreferenceOperationOutcome(
  record: PreferenceFieldRecord | null,
  edit: PreferenceEdit,
): PreferenceOperationOutcome {
  const { operation } = edit;
  if (operation === undefined || !isAccountPreferenceOperation(operation)) {
    const next = applyPreferenceEdit(record, edit);
    return next === null
      ? { kind: "unchanged" }
      : { kind: "applied", record: next };
  }
  const version =
    typeof record?.version === "number" ? record.version : edit.version;
  if (version > edit.version) return { kind: "unchanged" };
  const state = migratePreferenceState(
    accountPreferenceOperationRoute(operation),
    record?.state,
    { from: version, to: edit.version },
    { settings: null, leftPanel: null },
  );
  const live = isFieldRecord(state) ? state : {};
  const result = applyOperation(live, operation);
  if (result.kind !== "applied") return result;
  if (result.state === live && operation.kind.startsWith("pin-"))
    return { kind: "unchanged" };
  const next = { ...record, version: edit.version, state: result.state };
  return jsonValuesEqual(record, next)
    ? { kind: "unchanged" }
    : { kind: "applied", record: next };
}

export function applyAccountPreferenceOperation(
  record: PreferenceFieldRecord | null,
  edit: PreferenceEdit,
): PreferenceFieldRecord | null {
  const outcome = applyAccountPreferenceOperationOutcome(record, edit);
  if (outcome.kind === "applied") return outcome.record;
  return edit.operation === undefined ? null : record;
}
