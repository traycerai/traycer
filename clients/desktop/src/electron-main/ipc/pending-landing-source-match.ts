import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { SubmittedCommandWitness } from "@/lib/composer/tiptap-json-content";
import { pendingLandingChatCards } from "@/lib/sandboxes/pending-landing-issue-record";
import { pendingLandingSourceContent } from "@/lib/sandboxes/pending-landing-source-content";
import { pendingLandingMarkerMatch } from "@/lib/sandboxes/pending-landing-marker";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import {
  pendingLandingMessageImages,
  pendingLandingSetupFileLinked,
  type PendingLandingImage,
} from "./pending-landing-content-match";
import { pendingLandingSetup } from "./pending-landing-setup";

/** Compare a validated initial pending message to its exact original window row. */
export function pendingLandingSourceMatch(
  raw: Readonly<Record<string, unknown>>,
  accountId: string,
  expected: PerWindowLandingDraft,
  command: SubmittedCommandWitness | null,
): readonly PendingLandingImage[] | null {
  try {
    if (
      !pendingLandingMarkerMatch(
        raw,
        expected.content,
        expected.deviceOnly,
        accountId,
      )
    )
      return null;
    const setup = pendingLandingSetup(raw);
    if (
      setup === null ||
      !jsonValuesEqual(expected.sandboxSetupOrigin, setup.sandboxSetupOrigin) ||
      !jsonValuesEqual(expected.sandboxSetupStage, setup.sandboxSetupStage) ||
      !jsonValuesEqual(expected.sandboxSetupFixFile, setup.sandboxSetupFixFile)
    )
      return null;
    const source = isFieldRecord(expected.deviceOnly)
      ? expected.deviceOnly.content
      : expected.content;
    const cards = pendingLandingChatCards(raw.request);
    if (
      cards === null ||
      (cards !== undefined && expected.mirrorHostId !== undefined)
    )
      return null;
    const submitted = pendingLandingSourceContent(
      source,
      raw.content,
      command,
      { request: raw.request, accountId },
    );
    if (submitted === null) return null;
    const images = pendingLandingMessageImages(submitted, raw.content, cards);
    if (
      images === null ||
      !pendingLandingSetupFileLinked(submitted, setup.sandboxSetupFixFile)
    )
      return null;
    return images;
  } catch {
    return null;
  }
}
