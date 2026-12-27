import { useCallback } from "react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";

import {
  appendArtifactQuoteToDraft,
  appendArtifactQuoteToNewConversationDraft,
  type ArtifactQuote,
} from "@/components/chat/quote/append-artifact-quote-to-draft";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  readArtifactPin,
  useArtifactPinOn,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  drawableIndexArtifact,
  indexArtifactStatus,
} from "@/stores/epics/artifact-index/pinned-artifact";

type QuoteContent = Pick<ArtifactQuote, "blocks">;

/** What a quote cites of the artifact as it is now. */
interface QuoteFacts {
  readonly title: string;
  readonly status: number | null;
}

function projectedQuoteFacts(
  artifacts: ArtifactsSlice,
  artifactId: string,
): QuoteFacts | null {
  return Object.hasOwn(artifacts.byId, artifactId)
    ? artifacts.byId[artifactId]
    : null;
}

function pinnedQuoteFacts(
  artifact: EpicIndexArtifact | null,
): QuoteFacts | null {
  return artifact === null
    ? null
    : { title: artifact.title, status: indexArtifactStatus(artifact) };
}

interface UseArtifactQuoteActionsArgs {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly artifactId: string;
  readonly artifactKind: EpicArtifactKind;
}

export interface ArtifactQuoteActions {
  /** Quotes into an existing chat, then brings that chat forward. */
  readonly quoteToChat: (chatId: string, snapshot: QuoteContent) => void;
  /**
   * Opens the New Conversation modal with the quote already in its composer.
   * Nothing is created until the user sends.
   */
  readonly quoteToNewChat: (snapshot: QuoteContent) => void;
}

/**
 * Sends an artifact excerpt into a chat's composer draft and puts that chat
 * in front of the user. Never submits.
 *
 * The artifact's title and status are read at send time, from its pin where
 * the task is read through the index lane, else from the open-epic
 * projection: the chip is a citation of the artifact as it is now, and the
 * title may have changed since the tile was opened. While the index is
 * withheld it cites the artifact as last answered.
 */
export function useArtifactQuoteActions(
  args: UseArtifactQuoteActionsArgs,
): ArtifactQuoteActions {
  const { epicId, viewTabId, artifactId, artifactKind } = args;
  const handle = useOpenEpicHandle();
  const openNewConversationModal = useNewConversationModalOpenStore(
    (state) => state.open,
  );
  const revealChat = useRevealChatInTab({ epicId, viewTabId });

  // Held while the actions are mounted, so the row is current at send time.
  const indexSession = useArtifactIndexDisplaySession();
  useArtifactPinOn(indexSession, artifactId, "row");

  const buildQuote = useCallback(
    (snapshot: QuoteContent): ArtifactQuote => {
      const artifact =
        indexSession === null
          ? projectedQuoteFacts(handle.store.getState().artifacts, artifactId)
          : pinnedQuoteFacts(
              drawableIndexArtifact(
                readArtifactPin(indexSession, artifactId, "row"),
              ),
            );
      return {
        epicId,
        artifactId,
        artifactKind,
        artifactTitle: artifact?.title ?? "Untitled",
        artifactStatus: artifact?.status ?? null,
        blocks: snapshot.blocks,
      };
    },
    [artifactId, artifactKind, epicId, handle, indexSession],
  );

  const quoteToChat = useCallback(
    (chatId: string, snapshot: QuoteContent) => {
      // Draft first: a composer that is not mounted yet reads this as its
      // initial content, and one that is already mounted syncs and focuses on
      // the store bump. Either way the quote is there before the tile lands.
      appendArtifactQuoteToDraft({ epicId, chatId }, buildQuote(snapshot));
      revealChat(chatId);
    },
    [buildQuote, epicId, revealChat],
  );

  const quoteToNewChat = useCallback(
    (snapshot: QuoteContent) => {
      appendArtifactQuoteToNewConversationDraft(buildQuote(snapshot));
      openNewConversationModal({
        epicId,
        tabId: viewTabId,
        placement: null,
        parentId: null,
        // An artifact does not live on one machine - its file is projected onto
        // every host serving the epic - so the new chat gets the epic's normal
        // placement rather than a named host. Only a source that exists on
        // exactly one host (a terminal) names one.
        hostId: null,
      });
    },
    [buildQuote, epicId, openNewConversationModal, viewTabId],
  );

  return { quoteToChat, quoteToNewChat };
}
