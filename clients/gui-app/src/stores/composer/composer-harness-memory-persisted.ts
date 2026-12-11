import { isRecord } from "@/lib/editor/prosemirror-json";
import { type PersistMigration } from "@/lib/persist/migrate-on-read";
import type { GuiHarnessId } from "@traycer/protocol/host";

// Effort + service tier as stored on `ChatRunSettings` (both nullable). Every
// memory shape below carries this pair, so it is their single shared base.
export interface EffortTier {
  readonly reasoningEffort: string | null; // ChatRunSettings.reasoningEffort shape
  readonly serviceTier: string | null; // ChatRunSettings.serviceTier shape
}

export interface HarnessModelEffortRecord extends EffortTier {
  readonly updatedAt: number;
}

/**
 * One host's harness memory. Hosts have different harness/model/profile
 * catalogs, so every map is bucketed by the host the selection was committed
 * on - a cross-host read would restore state the reading host may not serve.
 */
export interface ComposerHarnessMemoryHostBucket {
  // harnessId -> last explicitly selected profile. `null` is the ambient
  // Terminal profile and is stored deliberately (rather than represented by
  // a missing key) so it can replace an earlier managed-profile selection.
  readonly lastProfileByHarness: Partial<Record<GuiHarnessId, string | null>>;
  // harnessId -> last committed model slug. Profile memory is deliberately
  // separate so changing credentials cannot change the remembered model.
  readonly lastModelByHarness: Record<string, string>;
  // (harnessId, modelSlug) -> effort/tier, LRU-capped by updatedAt. Like the
  // last model, these settings belong to the provider/model, not a profile.
  readonly effortByHarnessModel: Record<string, HarnessModelEffortRecord>;
}

// Keeps the pre-profile persisted key byte-identical, so v1 ambient records
// migrate without rewriting their provider/model identity.
export function harnessModelKey(harnessId: string, modelSlug: string): string {
  return `${harnessId} ${modelSlug}`;
}

export function readProfileMemory(
  persisted: unknown,
): Record<string, string | null> {
  if (!isRecord(persisted)) return {};
  return Object.fromEntries(
    Object.entries(persisted).flatMap(([harnessId, profileId]) =>
      typeof profileId === "string" || profileId === null
        ? [[harnessId, profileId]]
        : [],
    ),
  );
}

function isUnknownArray(value: unknown): value is ReadonlyArray<unknown> {
  return Array.isArray(value);
}

export function ownRecordValue<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

interface LegacyHarnessProfileKey {
  readonly harnessId: string;
  readonly profileId: string | null;
}

interface LegacyHarnessModelKey extends LegacyHarnessProfileKey {
  readonly modelSlug: string;
}

interface LegacyEffortCandidate {
  readonly profileId: string | null;
  readonly record: HarnessModelEffortRecord;
}

function parseJsonTuple(value: string): unknown {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed;
  } catch {
    return null;
  }
}

function parseLegacyHarnessProfileKey(
  key: string,
): LegacyHarnessProfileKey | null {
  if (!key.startsWith("[")) return { harnessId: key, profileId: null };
  const tuple = parseJsonTuple(key);
  if (
    !isUnknownArray(tuple) ||
    tuple.length !== 2 ||
    typeof tuple[0] !== "string" ||
    (typeof tuple[1] !== "string" && tuple[1] !== null)
  ) {
    return null;
  }
  return { harnessId: tuple[0], profileId: tuple[1] };
}

function parseLegacyHarnessModelKey(key: string): LegacyHarnessModelKey | null {
  if (key.startsWith("[")) {
    const tuple = parseJsonTuple(key);
    if (
      !isUnknownArray(tuple) ||
      tuple.length !== 3 ||
      typeof tuple[0] !== "string" ||
      (typeof tuple[1] !== "string" && tuple[1] !== null) ||
      typeof tuple[2] !== "string"
    ) {
      return null;
    }
    return {
      harnessId: tuple[0],
      profileId: tuple[1],
      modelSlug: tuple[2],
    };
  }
  const separatorIndex = key.indexOf(" ");
  if (separatorIndex <= 0 || separatorIndex === key.length - 1) return null;
  return {
    harnessId: key.slice(0, separatorIndex),
    profileId: null,
    modelSlug: key.slice(separatorIndex + 1),
  };
}

function parseEffortRecord(value: unknown): HarnessModelEffortRecord | null {
  if (!isRecord(value)) return null;
  const { reasoningEffort, serviceTier, updatedAt } = value;
  if (
    (typeof reasoningEffort !== "string" && reasoningEffort !== null) ||
    (typeof serviceTier !== "string" && serviceTier !== null) ||
    typeof updatedAt !== "number" ||
    !Number.isFinite(updatedAt)
  ) {
    return null;
  }
  return { reasoningEffort, serviceTier, updatedAt };
}

function legacySelectionKey(input: LegacyHarnessModelKey): string {
  return JSON.stringify([input.harnessId, input.profileId, input.modelSlug]);
}

interface ComposerHarnessMemoryPersistedState {
  readonly lastProfileByHarness: Record<string, string | null>;
  readonly lastModelByHarness: Record<string, string>;
  readonly effortByHarnessModel: Record<string, HarnessModelEffortRecord>;
}

interface ComposerHarnessMemoryPersistedStateV3 {
  readonly byHost: Record<string, ComposerHarnessMemoryHostBucket>;
  readonly legacy: ComposerHarnessMemoryHostBucket;
}

/**
 * v1/v2 -> flat-map normalization, reused by the v3 migration as the `legacy`
 * bucket. v1 scoped model and effort memory to a provider profile, so
 * changing credentials could restore a different model/reasoning tuple; v2
 * keeps profile memory independent and collapses profile-scoped records to
 * the most recently updated provider/model records. Running it on v2 data is
 * a no-op normalization (plain keys parse as themselves), so one tolerant
 * pass covers both stored versions.
 */
export function migrateComposerHarnessMemoryPersistedState(
  persisted: unknown,
): ComposerHarnessMemoryPersistedState {
  if (!isRecord(persisted)) {
    return {
      lastProfileByHarness: {},
      lastModelByHarness: {},
      effortByHarnessModel: {},
    };
  }
  const lastProfileByHarness = readProfileMemory(
    persisted.lastProfileByHarness,
  );
  const legacyEffortEntries = isRecord(persisted.effortByHarnessModel)
    ? Object.entries(persisted.effortByHarnessModel).flatMap(([key, value]) => {
        const parsedKey = parseLegacyHarnessModelKey(key);
        const record = parseEffortRecord(value);
        return parsedKey === null || record === null
          ? []
          : [{ ...parsedKey, record }];
      })
    : [];
  const updatedAtByLegacySelection = new Map(
    legacyEffortEntries.map((entry) => [
      legacySelectionKey(entry),
      entry.record.updatedAt,
    ]),
  );
  const effortCandidates = legacyEffortEntries.reduce<
    Record<string, LegacyEffortCandidate>
  >((records, entry) => {
    const key = harnessModelKey(entry.harnessId, entry.modelSlug);
    const existing = ownRecordValue(records, key);
    const rememberedProfile = lastProfileByHarness[entry.harnessId];
    const candidateBreaksTie =
      existing !== undefined &&
      entry.record.updatedAt === existing.record.updatedAt &&
      entry.profileId === rememberedProfile &&
      existing.profileId !== rememberedProfile;
    if (
      existing === undefined ||
      entry.record.updatedAt > existing.record.updatedAt ||
      candidateBreaksTie
    ) {
      records[key] = {
        profileId: entry.profileId,
        record: entry.record,
      };
    }
    return records;
  }, {});
  const effortByHarnessModel = Object.fromEntries(
    Object.entries(effortCandidates).map(([key, candidate]) => [
      key,
      candidate.record,
    ]),
  );
  const lastModelCandidates = isRecord(persisted.lastModelByHarness)
    ? Object.entries(persisted.lastModelByHarness).flatMap(
        ([key, modelSlug]) => {
          const parsedKey = parseLegacyHarnessProfileKey(key);
          if (parsedKey === null || typeof modelSlug !== "string") return [];
          return [
            {
              ...parsedKey,
              modelSlug,
              updatedAt:
                updatedAtByLegacySelection.get(
                  legacySelectionKey({ ...parsedKey, modelSlug }),
                ) ?? -1,
            },
          ];
        },
      )
    : [];
  const lastModelByHarness = lastModelCandidates.reduce<
    Record<string, LegacyHarnessModelKey & { readonly updatedAt: number }>
  >((candidates, candidate) => {
    const existing = ownRecordValue(candidates, candidate.harnessId);
    const rememberedProfile = lastProfileByHarness[candidate.harnessId];
    const candidateBreaksTie =
      existing !== undefined &&
      candidate.updatedAt === existing.updatedAt &&
      candidate.profileId === rememberedProfile;
    if (
      existing === undefined ||
      candidate.updatedAt > existing.updatedAt ||
      candidateBreaksTie
    ) {
      candidates[candidate.harnessId] = candidate;
    }
    return candidates;
  }, {});
  return {
    lastProfileByHarness,
    lastModelByHarness: Object.fromEntries(
      Object.entries(lastModelByHarness).map(([harnessId, candidate]) => [
        harnessId,
        candidate.modelSlug,
      ]),
    ),
    effortByHarnessModel,
  };
}

/**
 * v3 migration: every earlier version's flat maps become the read-only
 * `legacy` fallback; per-host buckets start empty and fill as each host is
 * actually used. A migration cannot know which host the flat data belonged
 * to, so it is deliberately NOT assigned to any host bucket.
 */
export function migrateComposerHarnessMemoryPersistedStateV3(
  persisted: unknown,
): ComposerHarnessMemoryPersistedStateV3 {
  return {
    byHost: {},
    legacy: migrateComposerHarnessMemoryPersistedState(persisted),
  };
}

export const HARNESS_MEMORY_MIGRATION = {
  version: 3,
  migrate: (persisted: unknown) => ({
    ...migrateComposerHarnessMemoryPersistedStateV3(persisted),
    lastExplicitProfileByHarness: {},
  }),
} satisfies PersistMigration;

// LRU cap on the per-(harness, model) effort/tier map. Matches the epic cap in
// `composer-run-settings-store`; an evicted record falls back to the model's
// own default effort/tier on the next visit.
export const COMPOSER_HARNESS_MEMORY_CAP = 200;
