/**
 * This device's read marks per task, for tasks read through the index lane
 * (`epic.index.subscribe`). Kept on the device; the app sends them when it
 * opens a task's lane and a small update on each read, and the serving
 * computer holds them in memory for that connection only.
 *
 * Per task: a history token, a watermark (everything at or below it is
 * read), and marks for artifacts read above it, at most
 * `EPIC_INDEX_MAX_READ_MARKS`. The serving computer issues the watermark (on
 * the first open, for another history, on "mark all as read"); the app never
 * computes one. Marks of another history are dropped, never compared.
 *
 * A separate store from `artifact-read-state-store.ts`, which tasks still read
 * through `epic.state.subscribe@1` use until it is removed. Neither reads the
 * other and nothing moves between them.
 */
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import type {
  EpicIndexActivity,
  EpicIndexReadStanding,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { EpicIndexDeviceReadMarks } from "@traycer-clients/shared/epic-lanes/epic-index-read-marks";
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
import type { ArtifactIndexReadMarksPort } from "./artifact-index/artifact-index-read-sync";
import {
  applyArtifactReadMarksChange,
  parseReadMarksByEpic,
  type ArtifactReadMarksByEpic,
  type ArtifactReadMarksChange,
} from "./artifact-read-marks-record";

interface ArtifactReadMarksState {
  readonly marksByEpic: ArtifactReadMarksByEpic;
  /** The serving computer issued `watermark` for `history`. */
  readonly issueWatermark: (
    epicId: string,
    history: string,
    watermark: EpicIndexActivity,
  ) => void;
  /** Record a read; `true` when the device's marks changed. */
  readonly recordRead: (
    epicId: string,
    history: string,
    artifactId: string,
    activity: EpicIndexActivity,
  ) => boolean;
}

export const ARTIFACT_READ_MARKS_PERSIST_KEY = persistKey(
  STORE_KEYS.artifactReadMarks,
);

export const useArtifactReadMarksStore = create<ArtifactReadMarksState>()(
  persistRouted(
    (set, get) => {
      const change = (operation: ArtifactReadMarksChange): boolean => {
        const next = applyArtifactReadMarksChange(get().marksByEpic, operation);
        if (next === null) return false;
        withPreferenceOperation(operation, () => set({ marksByEpic: next }));
        return true;
      };
      return {
        marksByEpic: {},
        issueWatermark: (epicId, history, watermark) => {
          change({
            kind: "artifact-read-watermark",
            epicId,
            history,
            watermark,
          });
        },
        recordRead: (epicId, history, artifactId, activity) =>
          change({
            kind: "artifact-read-mark",
            epicId,
            history,
            artifactId,
            activity,
          }),
      };
    },
    {
      ...basePersistOptions(ARTIFACT_READ_MARKS_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      partialize: (state) => ({ marksByEpic: state.marksByEpic }),
      // Persisted data is read through the record's parser: an entry of
      // another shape is dropped rather than compared.
      merge: (persisted, current) => ({
        ...current,
        marksByEpic: parseReadMarksByEpic(
          typeof persisted === "object" &&
            persisted !== null &&
            "marksByEpic" in persisted
            ? persisted.marksByEpic
            : null,
        ),
      }),
    },
  ),
);

installCrossWindowRehydrate(
  useArtifactReadMarksStore,
  ARTIFACT_READ_MARKS_PERSIST_KEY,
);

function marksOf(
  byEpic: ArtifactReadMarksByEpic,
  epicId: string,
): EpicIndexDeviceReadMarks | null {
  return Object.hasOwn(byEpic, epicId) ? byEpic[epicId] : null;
}

/** What a `standing` says about the device's marks for the task. */
function applyReadStanding(
  epicId: string,
  standing: EpicIndexReadStanding,
): void {
  switch (standing.state) {
    case "issued":
      useArtifactReadMarksStore
        .getState()
        .issueWatermark(epicId, standing.history, standing.watermark);
      return;
    case "applied":
    case "withheld":
      // `applied`: the marks sent are in force. `withheld`: no marks are, and
      // the device keeps its own untouched.
      return;
  }
}

/** The device's read marks for one task, as its index lane session uses them. */
export function artifactReadMarksPort(
  epicId: string,
): ArtifactIndexReadMarksPort {
  return {
    read: () =>
      marksOf(useArtifactReadMarksStore.getState().marksByEpic, epicId),
    subscribe: (listener) =>
      useArtifactReadMarksStore.subscribe((state, previous) => {
        if (
          marksOf(state.marksByEpic, epicId) !==
          marksOf(previous.marksByEpic, epicId)
        ) {
          listener();
        }
      }),
    applyStanding: (standing) => applyReadStanding(epicId, standing),
    record: (artifactId, token) => {
      useArtifactReadMarksStore
        .getState()
        .recordRead(epicId, token.history, artifactId, token.activity);
    },
  };
}
