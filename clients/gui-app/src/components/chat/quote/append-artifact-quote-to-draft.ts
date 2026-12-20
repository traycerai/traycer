import type { JsonContent } from "@traycer/protocol/common/registry";
import { artifactMentionContextType } from "@traycer/protocol/common/composer-mention-attrs";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { epicArtifactMentionToken } from "@traycer/protocol/host/epic/unary-schemas";

import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";
import type { EntityMentionAttachment } from "@/lib/composer/types";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

import {
  appendBlocks,
  appendBlocksToNewConversationDraft,
} from "./append-quote-to-draft";

export interface ArtifactMentionRef {
  readonly epicId: string;
  readonly artifactId: string;
  readonly artifactKind: EpicArtifactKind;
  /** Artifact title, as the sidebar and the mention picker both show it. */
  readonly artifactTitle: string;
  /** Ticket/story status code, `null` for kinds that have none. */
  readonly artifactStatus: number | null;
}

export interface ArtifactQuote extends ArtifactMentionRef {
  /**
   * The excerpt, already shaped for the composer schema: paragraphs per line,
   * or one `codeBlock` for a selection wholly inside a code block.
   */
  readonly blocks: ReadonlyArray<JsonContent>;
}

/**
 * The two blocks an artifact quote adds to a chat draft:
 *
 * 1. a `sourcedQuote` wrapping the excerpt - which the protocol serializer
 *    renders as `<quoted_artifact artifact_type=… artifact_id=… epic_id=…>`, the
 *    tag that node was built for;
 * 2. a paragraph holding the artifact's mention chip - the same pointer the
 *    `@`-picker inserts, which the host resolves to the artifact path.
 *
 * The chip follows the quote rather than leading it because the quote is what
 * the user selected and the chip is the citation for it.
 */
export function buildArtifactQuoteBlocks(
  quote: ArtifactQuote,
): ReadonlyArray<JsonContent> {
  return [
    {
      type: "sourcedQuote",
      attrs: {
        sourceType: quote.artifactKind,
        sourceId: quote.artifactId,
        sourceEpicId: quote.epicId,
      },
      content: [...quote.blocks],
    },
    artifactMentionParagraph(quote),
  ];
}

/**
 * Appends an artifact quote to a chat's composer draft. Never replaces the
 * draft and never sends: the user reviews and submits. See
 * `appendTerminalQuoteToDraft` for why the store bump is enough to land the
 * caret after the chip.
 */
export function appendArtifactQuoteToDraft(
  address: ChatDraftAddress,
  quote: ArtifactQuote,
): void {
  const draft = readComposerDraftSnapshot(address);
  const next = appendBlocks(draft.content, buildArtifactQuoteBlocks(quote));
  useComposerDraftStore.getState().replaceDraft(address, next, null);
}

/**
 * Appends an artifact's mention chip (without a quoted excerpt) to a chat's
 * composer draft. Never replaces the draft and never sends.
 */
export function appendArtifactMentionToDraft(
  address: ChatDraftAddress,
  artifact: ArtifactMentionRef,
): void {
  const draft = readComposerDraftSnapshot(address);
  const next = appendBlocks(draft.content, [
    artifactMentionParagraph(artifact),
  ]);
  useComposerDraftStore.getState().replaceDraft(address, next, null);
}

/**
 * The same two blocks, appended to the new-conversation modal's per-epic draft
 * - the quote path for a chat that does not exist yet.
 */
export function appendArtifactQuoteToNewConversationDraft(
  quote: ArtifactQuote,
): void {
  appendBlocksToNewConversationDraft(
    quote.epicId,
    buildArtifactQuoteBlocks(quote),
  );
}

function artifactMentionParagraph(artifact: ArtifactMentionRef): JsonContent {
  return {
    type: "paragraph",
    content: [
      {
        type: "mention",
        attrs: mentionAttrsFromAttachment(artifactMention(artifact)),
      },
      { type: "text", text: " " },
    ],
  };
}

function artifactMention(
  artifact: ArtifactMentionRef,
): EntityMentionAttachment {
  return {
    kind: "mention",
    contextType: artifactMentionContextType(artifact.artifactKind),
    // Same token the picker builds, so a quoted reference and a typed one are
    // indistinguishable downstream.
    path: epicArtifactMentionToken(
      artifact.artifactKind,
      artifact.epicId,
      artifact.artifactId,
    ),
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: artifact.artifactTitle,
    description: "",
    epicId: artifact.epicId,
    artifactId: artifact.artifactId,
    artifactType: artifact.artifactKind,
    chatId: null,
    terminalAgentId: null,
    terminalId: null,
    botId: null,
    botTrunkChatId: null,
    status: artifact.artifactStatus,
  };
}
