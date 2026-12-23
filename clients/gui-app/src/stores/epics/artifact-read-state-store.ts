import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  installCrossWindowRehydrate,
  basePersistOptions,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";

/**
 * Per-device unread tracking for epic artifacts, persisted on the device so a
 * user's read/unread view survives reloads and app restarts. Collaborators and
 * other devices each keep their own view of what's "new".
 *
 * Two cooperating maps:
 *   - `seedAtByEpic[epicId]`: a per-epic baseline MARKER. Its presence means
 *     "this device has captured this epic's baseline"; the timestamp value is
 *     informational only and is never compared against artifact versions. Until
 *     an epic is seeded, every artifact reads as read - this suppresses the
 *     "sea of blue dots" on the very first navigation to an epic.
 *   - `lastSeenByArtifact[epicId][artifactId]`: the latest `updatedAt` the user
 *     has acknowledged - seeded at baseline for every artifact present on first
 *     open, then advanced by `markRead`. Newer remote edits re-mark the artifact
 *     unread until viewed again.
 *
 * Reliability contract:
 *   - An artifact present at first open is seeded with its concrete version, so
 *     it stays read across restarts and is immune to clock skew between the
 *     host/cloud and this renderer.
 *   - An artifact that appears AFTER the baseline has no `lastSeen` entry, so it
 *     reads as unread without any wall-clock comparison - this is what makes a
 *     newly created artifact reliably show its marker.
 *
 * `markRead` writes the supplied `updatedAt` (not `Date.now()`), so repeated
 * calls with the same artifact version are exact no-ops at the selector
 * boundary - no spurious store mutations during a steady-state view.
 */
interface ArtifactReadState {
  readonly seedAtByEpic: Readonly<Record<string, number>>;
  readonly lastSeenByArtifact: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
  markRead: (epicId: string, artifactId: string, updatedAt: number) => void;
  seedEpicArtifacts: (
    epicId: string,
    artifacts: ReadonlyArray<{
      readonly id: string;
      readonly updatedAt: number;
    }>,
  ) => void;
}

export const ARTIFACT_READ_STATE_PERSIST_KEY = persistKey(
  STORE_KEYS.artifactReadState,
);

export const useArtifactReadStateStore = create<ArtifactReadState>()(
  persistRouted(
    (set, get) => ({
      seedAtByEpic: {},
      lastSeenByArtifact: {},
      markRead: (epicId, artifactId, updatedAt) => {
        const { lastSeenByArtifact } = get();
        const entries: Readonly<Record<string, number>> = Object.hasOwn(
          lastSeenByArtifact,
          epicId,
        )
          ? lastSeenByArtifact[epicId]
          : {};
        if (
          Object.hasOwn(entries, artifactId) &&
          entries[artifactId] >= updatedAt
        )
          return;
        withPreferenceOperation(
          {
            kind: "artifact-read",
            epicId,
            seedAt: null,
            artifacts: [{ id: artifactId, updatedAt }],
          },
          () =>
            set({
              lastSeenByArtifact: {
                ...lastSeenByArtifact,
                [epicId]: { ...entries, [artifactId]: updatedAt },
              },
            }),
        );
      },
      seedEpicArtifacts: (epicId, artifacts) => {
        const { seedAtByEpic, lastSeenByArtifact } = get();
        if (Object.hasOwn(seedAtByEpic, epicId)) return;
        const seedAt = Date.now();
        const entries = { ...lastSeenByArtifact[epicId] };
        for (const { id, updatedAt } of artifacts) {
          if (!Object.hasOwn(entries, id) || entries[id] < updatedAt)
            entries[id] = updatedAt;
        }
        withPreferenceOperation(
          { kind: "artifact-read", epicId, seedAt, artifacts },
          () =>
            set({
              seedAtByEpic: { ...seedAtByEpic, [epicId]: seedAt },
              lastSeenByArtifact: { ...lastSeenByArtifact, [epicId]: entries },
            }),
        );
      },
    }),
    {
      ...basePersistOptions(ARTIFACT_READ_STATE_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      // Persist only the data maps; actions come from the initializer on rehydrate.
      partialize: (state) => ({
        seedAtByEpic: state.seedAtByEpic,
        lastSeenByArtifact: state.lastSeenByArtifact,
      }),
    },
  ),
);

installCrossWindowRehydrate(
  useArtifactReadStateStore,
  ARTIFACT_READ_STATE_PERSIST_KEY,
);

/**
 * Pure unread predicate over the read-state snapshot maps. The single source of
 * the rule, shared by the per-node marker hook and any whole-tree pass.
 *
 * An epic with no baseline marker yet reads as fully read (suppress markers
 * until the session seed lands). Once seeded, an artifact is unread iff we have
 * never acknowledged a version at least as new as `updatedAt` - which includes
 * artifacts created after the baseline (no `lastSeen` entry at all). The rule
 * never compares wall clocks, so host/renderer clock skew cannot hide a new
 * artifact's marker.
 */
export function isArtifactUnread(args: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly updatedAt: number;
  readonly seedAtByEpic: Readonly<Record<string, number>>;
  readonly lastSeenByArtifact: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
}): boolean {
  if (!Object.hasOwn(args.seedAtByEpic, args.epicId)) return false;
  const epicEntries = Object.hasOwn(args.lastSeenByArtifact, args.epicId)
    ? args.lastSeenByArtifact[args.epicId]
    : null;
  if (epicEntries === null || !Object.hasOwn(epicEntries, args.artifactId)) {
    return true;
  }
  return epicEntries[args.artifactId] < args.updatedAt;
}
