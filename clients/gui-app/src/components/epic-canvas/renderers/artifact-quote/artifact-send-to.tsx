import { useState } from "react";
import type { Editor } from "@tiptap/core";
import type { MarkdownArtifactKind } from "@traycer/protocol/common/registry";

import { SendToButton } from "@/components/task-bots/send-to-button";
import { useSendToRecipients } from "@/components/task-bots/use-send-to-recipients";
import { readEditorOverlayAnchor } from "@/editor-core/editor-overlay-scope";
import { hideArtifactToolbar } from "@/editor-core/toolbar/artifact-toolbar-position";

import {
  snapshotArtifactQuote,
  type ArtifactQuoteSnapshot,
} from "./artifact-quote-snapshot";
import { useArtifactQuoteActions } from "./use-artifact-quote-actions";

/**
 * Send to in a markdown artifact's selection bar. The excerpt is read from
 * this tile's own editor when it is sent, so a sibling pane editing the same
 * artifact keeps its own selection.
 */
export function ArtifactSendTo(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly artifactId: string;
  readonly artifactKind: MarkdownArtifactKind;
  readonly editor: Editor;
  /** The selection bar, which the list opens inside. */
  readonly menuContainer: HTMLElement | null;
  /** False while the tile may not act: being moved, or under a cover. */
  readonly canAct: () => boolean;
}) {
  const { editor, canAct } = props;
  // An artifact is on every computer serving the task, so any bot can read it.
  const recipients = useSendToRecipients({
    epicId: props.epicId,
    viewTabId: props.viewTabId,
    sourceHostId: null,
  });
  const actions = useArtifactQuoteActions(props);
  const [menuOpen, setMenuOpen] = useState(false);
  const sendSelection = (send: (quote: ArtifactQuoteSnapshot) => void) => {
    if (!canAct()) return;
    readEditorOverlayAnchor(editor, () => {
      const quote = snapshotArtifactQuote(editor.state);
      if (quote === null) return;
      send(quote);
      // The person has gone to the chat; the bar would otherwise float over
      // the artifact until the editor is next touched.
      hideArtifactToolbar(editor);
    });
  };
  return (
    <SendToButton
      epicId={props.epicId}
      recipients={recipients.recipients}
      sendTo={recipients.sendTo}
      verb="Send to"
      onSend={(chatId) =>
        sendSelection((quote) => actions.quoteToChat(chatId, quote))
      }
      onNewBot={() => sendSelection(actions.quoteToNewChat)}
      variant="ghost"
      disabled={false}
      pending={false}
      menuOpen={menuOpen}
      onMenuOpenChange={setMenuOpen}
      onMenuClosed={null}
      menuContainer={props.menuContainer}
    />
  );
}
