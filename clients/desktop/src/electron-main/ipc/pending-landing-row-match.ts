import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  pendingLandingMessageImages,
  pendingLandingSetupFileLinked,
  type PendingLandingImage,
} from "./pending-landing-content-match";
import { pendingLandingMarkerMatch } from "@/lib/sandboxes/pending-landing-marker";
import { pendingLandingChatCards } from "@/lib/sandboxes/pending-landing-issue-record";
import { pendingLandingSetup } from "./pending-landing-setup";
import type { PendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";

export interface PendingLandingRowMatch {
  readonly runSettingsKey: string;
  readonly images: readonly PendingLandingImage[];
}

/** A whole row keeps its owner and card list even after the final card was removed. */
export function pendingLandingWholeContent(
  source: PendingLandingReturnRecord,
  cards: readonly BrowserAnnotationRecord[],
) {
  return {
    content: source.content,
    wholeDraftOwnerId: source.accountId,
    wholeDraftAnnotations: cards,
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
      : jsonValuesEqual(saved.returnedSandbox, {
          target: source.target,
          clientRequestId: source.clientRequestId,
          userId: source.accountId,
        })) ||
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
  let body = isFieldRecord(saved.deviceOnly)
    ? saved.deviceOnly.content
    : saved.content;
  const cards = pendingLandingChatCards(source.raw.request);
  if (cards === null) return null;
  if (cards !== undefined) {
    if (
      saved.mirrorHostId !== undefined ||
      !isFieldRecord(saved.content) ||
      !jsonValuesEqual(saved.content, pendingLandingWholeContent(source, cards))
    )
      return null;
    body = saved.content.content;
  }
  const images = pendingLandingMessageImages(source.content, body, cards);
  return images === null ||
    !pendingLandingSetupFileLinked(source.content, setup.sandboxSetupFixFile)
    ? null
    : { runSettingsKey: draftId, images };
}
