import { stringValue } from "@traycer/protocol/common/composer-mention-attrs";

/**
 * The attributes the prompt box's chip and quote nodes define, by node kind:
 * what a paste, an edit and a send of a message carry of each node (the
 * prompt box drops every other attribute). The app's editor defines its nodes
 * by these lists; the focused view's copy of a person's message keeps them.
 */

export const MENTION_ATTRIBUTE_NAMES: ReadonlyArray<string> = [
  "contextType",
  "id",
  "hostId",
  "path",
  "pathKind",
  "relPath",
  "absolutePath",
  "workspacePath",
  "label",
  "description",
  "gitType",
  "branchName",
  "commitHash",
  "epicId",
  "artifactId",
  "artifactType",
  "chatId",
  "terminalAgentId",
  "terminalId",
  "status",
  // Browser tab reference (`ContextType.BrowserTab`). `url` is already listed
  // below for GitHub; the browser-tab arm reuses it for the tab's address.
  "tabId",
  "sessionId",
  // Bot reference (`ContextType.Bot`): the LLM projection names the bot's
  // trunk agent, so a node without `botTrunkChatId` tells the agent nothing
  // it can message.
  "botId",
  "botTrunkChatId",
  // GitHub PR/issue references. These names are the protocol serializer's
  // (`MentionAttrs`), not local ones: `formatMentionForLLMQuery` reads them off
  // the submitted node by name to build `@github-pr:org/repo#N [url=…]`.
  "githubHost",
  "organizationLogin",
  "repositoryName",
  "issueNumber",
  "url",
];

export const SLASH_COMMAND_ATTRIBUTE_NAMES: ReadonlyArray<string> = [
  "commandName",
  "name",
  "id",
  "harnessId",
  "kind",
  "description",
  "argumentHint",
  "path",
  // Which character opened the picker. Display-only - it changes the chip's
  // label, never what the node serializes to.
  "trigger",
];

export const IMAGE_ATTACHMENT_ATTRIBUTE_NAMES: ReadonlyArray<string> = [
  "id",
  "fileName",
  "b64content",
  // Content hash of a persisted image. Editing an already-sent message loads its
  // hash-only node back into the editor; carrying `hash` through the schema lets
  // it round-trip to the host instead of being stripped (and the image lost).
  "hash",
  "mimeType",
  "size",
  // Whether these bytes may travel to the host BY HASH rather than inline —
  // metadata beside the `b64content | hash` payload XOR, never a third payload.
  //
  // It is a FACT stamped by the one place that can know it (the preparer, in
  // `composer-image-preparation.ts`): true only for a raster output the preparer
  // produced, false for its source-bytes fallback (SVG, AVIF, HEIC, BMP, bytes
  // that disagree with their declared type). `mimeType` cannot answer the
  // question, because the fallback keeps the SOURCE's declared type. The host's
  // staging seam refuses the complement of the same raster list, and the
  // `missing-attachment-bytes` refusal is the BACKSTOP for a disagreement — not
  // the rule, which lives here.
  //
  // Absent means false: a node of unknown provenance (a draft persisted before
  // this attr existed, a paste from an older client) is inline-only, which is
  // exactly today's behaviour and can never fail.
  "byHashEligible",
];

/** A sourced quote's source: where the quoted text came from. */
export const SOURCED_QUOTE_ATTRIBUTE_NAMES: ReadonlyArray<string> = [
  "sourceType",
  "sourceId",
  "sourceEpicId",
];

/**
 * A file chip's attributes but its size, which the editor parses back to a
 * number (`fileAttachmentSizeValue`).
 */
export const FILE_ATTACHMENT_ATTRIBUTE_NAMES: ReadonlyArray<string> = [
  "id",
  "hash",
  "fileName",
  "mediaType",
  "uploadState",
];

/**
 * Whether an image node carries what the message's gallery draws it from:
 * a stored image's hash or a draft's inline bytes.
 */
export function imageAttachmentHasPayload(
  attrs: Record<string, unknown> | undefined,
): boolean {
  return (
    stringValue(attrs?.["hash"]) !== null ||
    stringValue(attrs?.["b64content"]) !== null
  );
}
