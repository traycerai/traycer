import { legacyBatchSchemas } from "@traycer-clients/shared/legacy-import";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import { parseLandingDraft } from "../../ipc-contracts/window-state-parsers";
import type { DraftImageStore } from "../draft-images/draft-image-store";
import type { PerWindowState } from "../windows/per-window-state";
import type { JsonValue } from "../../ipc-contracts/desktop-state-types";
import type { LegacyFamilyApplier } from "./desktop-state-service";
import type { UndeliveredSendsStore } from "./undelivered-sends-store";

/** The sends file takes the legacy sends with its receipt. */
export function sendsLegacyApplier(
  store: UndeliveredSendsStore,
): LegacyFamilyApplier {
  return {
    prepare: (batch) => {
      const entries = store.prepareLegacy(
        legacyBatchSchemas.sends.parse(batch).entries,
      );
      return Promise.resolve(entries === null ? null : { entries });
    },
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
    prepare: async (batch) =>
      (await store.pinPresent(legacyBatchSchemas.images.parse(batch).hashes))
        ? batch
        : null,
    apply: (batch) =>
      store.pinLegacy(legacyBatchSchemas.images.parse(batch).hashes),
  };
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

/** The converting window's saved landing drafts take the stash's rows. */
export function stashLegacyApplier(
  windows: PerWindowState,
): LegacyFamilyApplier {
  return {
    prepare: (batch) => Promise.resolve(batch),
    apply: (batch, generation) => {
      const { windowId, rows } = stashRows(batch);
      return windows.takeLegacyStash(windowId, rows, generation);
    },
  };
}
