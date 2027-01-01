import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  pendingLandingContentMatch,
  pendingLandingSetupFileLinked,
  type PendingLandingImage,
} from "./pending-landing-content-match";
import { pendingLandingMarkerMatch } from "@/lib/sandboxes/pending-landing-marker";
import { pendingLandingSetup } from "./pending-landing-setup";
import type { PendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";
import { stagedCreateOrigin } from "@/lib/sandboxes/returned-sandbox-target";

export interface PendingLandingRowMatch {
  readonly runSettingsKey: string;
  readonly images: readonly PendingLandingImage[];
}

/** The proposal and its later proof must agree on what the create was sent with. */
export function pendingLandingSandbox(source: PendingLandingReturnRecord) {
  return {
    target: source.target,
    clientRequestId: source.clientRequestId,
    ...stagedCreateOrigin(source),
    userId: source.accountId,
  };
}

/** The unique main-owned row must still be the closed, exact returned draft. */
export function pendingLandingRowMatch(
  source: PendingLandingReturnRecord,
  draftId: string,
  saved: PerWindowLandingDraft,
  live: PerWindowLandingDraft,
): PendingLandingRowMatch | null {
  if (
    !jsonValuesEqual(saved, live) ||
    saved.id !== draftId ||
    saved.closed !== true ||
    saved.selection !== null ||
    saved.settings !== null ||
    saved.workspaceSeedPending !== false ||
    saved.runSettingsKey !== undefined ||
    saved.namedHostId !== undefined ||
    saved.accountFollowsDefault === true ||
    !jsonValuesEqual(saved.workspace, {
      folders: [],
      folderInfoByPath: {},
      primaryPath: null,
    }) ||
    !(source.target === null
      ? saved.returnedSandbox === undefined
      : jsonValuesEqual(
          saved.returnedSandbox,
          pendingLandingSandbox(source),
        )) ||
    !pendingLandingMarkerMatch(
      source.raw,
      saved.content,
      saved.deviceOnly,
      source.accountId,
    )
  )
    return null;
  const setup = pendingLandingSetup(source.raw);
  if (
    setup === null ||
    !jsonValuesEqual(saved.sandboxSetupOrigin, setup.sandboxSetupOrigin) ||
    !jsonValuesEqual(saved.sandboxSetupStage, setup.sandboxSetupStage) ||
    !jsonValuesEqual(saved.sandboxSetupFixFile, setup.sandboxSetupFixFile)
  )
    return null;
  const body = isFieldRecord(saved.deviceOnly)
    ? saved.deviceOnly.content
    : saved.content;
  const images = pendingLandingContentMatch(source.content, body);
  return images === null ||
    !pendingLandingSetupFileLinked(source.content, setup.sandboxSetupFixFile)
    ? null
    : { runSettingsKey: draftId, images };
}
