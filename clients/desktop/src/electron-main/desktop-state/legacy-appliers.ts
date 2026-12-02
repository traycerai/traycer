import {
  legacyBatchSchemas,
  type LegacyFamily,
} from "@traycer-clients/shared/legacy-import";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import { parseLandingDraft } from "../../ipc-contracts/window-state-parsers";
import type { DraftImageStore } from "../draft-images/draft-image-store";
import type {
  PendingStashDrafts,
  PerWindowState,
} from "../windows/per-window-state";
import type { JsonValue } from "../../ipc-contracts/desktop-state-types";
import type { LegacyFamilyApplier, LegacyStage } from "./desktop-state-service";
import type { UndeliveredSendsStore } from "./undelivered-sends-store";

/** The sends file takes the legacy sends with its receipt. */
export function sendsLegacyApplier(
  store: UndeliveredSendsStore,
): LegacyFamilyApplier {
  return {
    admit: () => Promise.resolve(true),
    apply: (batch) => {
      store.applyLegacy(legacyBatchSchemas.sends.parse(batch).entries);
      return Promise.resolve();
    },
  };
}

/** The image store pins the legacy images, admitted only while it holds every one. */
export function imagesLegacyApplier(
  store: DraftImageStore,
): LegacyFamilyApplier {
  return {
    admit: (batch) =>
      store.pinPresent(legacyBatchSchemas.images.parse(batch).hashes),
    apply: (batch) =>
      store.pinLegacy(legacyBatchSchemas.images.parse(batch).hashes),
  };
}

/** The service's pending legacy stages, as the stash's windows follow them. */
export interface PendingLegacyStages {
  pendingLegacyStage(family: LegacyFamily): LegacyStage | null;
  onLegacyPendingChanged(listener: () => void): () => void;
}

function stashRows(batch: JsonValue): {
  readonly windowId: string;
  readonly rows: readonly PerWindowLandingDraft[];
} {
  const { windowId, rows } = legacyBatchSchemas.stash.parse(batch);
  return {
    windowId,
    rows: rows.flatMap((row) => {
      const draft = parseLandingDraft(row);
      return draft === null ? [] : [{ ...draft, settings: null }];
    }),
  };
}

/** The draft ids a pending stash stage could still put in a window. */
function pendingStashDrafts(stage: LegacyStage | null): PendingStashDrafts {
  if (stage === null) return { kind: "none" };
  if (stage.kind !== "read") return { kind: "unknown" };
  return {
    kind: "rows",
    ids: new Set(stashRows(stage.batch).rows.map(({ id }) => id)),
  };
}

/**
 * The converting window's saved landing drafts take the stash's rows, and
 * the windows follow its stage until it settles.
 */
export function stashLegacyApplier(
  windows: PerWindowState,
  stages: PendingLegacyStages,
): LegacyFamilyApplier {
  windows.bindPendingStash(() =>
    pendingStashDrafts(stages.pendingLegacyStage("stash")),
  );
  stages.onLegacyPendingChanged(() => windows.pendingStashChanged());
  return {
    admit: () => Promise.resolve(true),
    apply: (batch, generation) => {
      const { windowId, rows } = stashRows(batch);
      return windows.takeLegacyStash(windowId, rows, generation);
    },
  };
}
