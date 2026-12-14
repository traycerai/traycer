import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { pendingLandingChatCards } from "@/lib/sandboxes/pending-landing-issue-record";
import { isJsonContent } from "@/lib/editor/prosemirror-json";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { stripBase64ImageNodes } from "@/lib/composer/strip-base64-image-nodes";
import {
  replaySubmittedChatJSONContent,
  type SubmittedCommandWitness,
} from "@/lib/composer/tiptap-json-content";

/** The owner and ordered cards must match before replaying the editor transform. */
function projectedEditorDocument(
  source: unknown,
  request: unknown,
  accountId: string,
): unknown {
  const cards = pendingLandingChatCards(request);
  if (cards === null || !isFieldRecord(source)) return null;
  if (cards === undefined) {
    if (
      Object.hasOwn(source, "wholeDraftOwnerId") ||
      Object.hasOwn(source, "wholeDraftAnnotations")
    )
      return null;
    return source;
  }
  if (
    Object.keys(source).length !== 3 ||
    !Object.hasOwn(source, "content") ||
    !Object.hasOwn(source, "wholeDraftOwnerId") ||
    !Object.hasOwn(source, "wholeDraftAnnotations") ||
    accountId.trim().length === 0 ||
    source.wholeDraftOwnerId !== accountId ||
    !jsonValuesEqual(source.wholeDraftAnnotations, cards)
  )
    return null;
  return source.content;
}

/** Compare the saved desktop projection with the exact submitted transform. */
export function pendingLandingSourceContent(
  projection: unknown,
  submitted: unknown,
  command: SubmittedCommandWitness | null,
  {
    request,
    accountId,
  }: { readonly request: unknown; readonly accountId: string },
): JsonContent | null {
  try {
    const source = projectedEditorDocument(projection, request, accountId);
    if (
      !isJsonContent(source, 0) ||
      source.type !== "doc" ||
      stripBase64ImageNodes(source) !== source
    )
      return null;
    for (const node of source.content ?? []) {
      if (node.type !== "attachmentGroup") break;
      if (
        Object.keys(node).some((key) => key !== "type" && key !== "content") ||
        (node.content ?? []).some((child) => child.type !== "imageAttachment")
      )
        return null;
    }
    const replay = replaySubmittedChatJSONContent(source, command);
    return replay.consumed && jsonValuesEqual(replay.content, submitted)
      ? replay.content
      : null;
  } catch {
    return null;
  }
}
