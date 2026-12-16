import { useCallback, useState, type RefObject } from "react";
import type { Terminal } from "@xterm/xterm";

import { useSendToRecipients } from "@/components/task-bots/use-send-to-recipients";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

import { TerminalQuoteControl } from "./terminal-quote-control";
import type { TerminalSelectionAnchor } from "./terminal-selection-anchor";
import {
  useTerminalQuoteActions,
  type TerminalQuoteActions,
} from "./use-terminal-quote-actions";
import { useTerminalQuoteSelection } from "./use-terminal-quote-selection";

interface TerminalQuoteOverlayProps {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly terminalId: string;
  /**
   * The host this tile is bound to. The terminal is local to it, so a chat
   * bound elsewhere cannot be sent the selection.
   */
  readonly terminalHostId: string;
  readonly terminalTitle: string;
  /** The shell's launch directory; `null` until the host's row is available. */
  readonly terminalCwd: string | null;
  /** This pane's live xterm engine; `null` until the tile has one. */
  readonly term: Terminal | null;
  /** The `position: relative` pane box the control positions itself within. */
  readonly paneRef: RefObject<HTMLElement | null>;
}

/**
 * Quoting targets the open Task's chats, so a terminal outside one has nowhere
 * to send a selection. Gate on the session rather than assuming it: the epic
 * canvas always has one, but the same pane chrome backs terminals that do not
 * (the landing panel), and those should get no affordance rather than a crash.
 */
export function TerminalQuoteOverlay(props: TerminalQuoteOverlayProps) {
  const handle = useMaybeOpenEpicHandle();
  if (handle === null) return null;
  return <TerminalQuoteOverlayLive {...props} />;
}

/**
 * Watches this pane for a selection, and owns the quote actions.
 *
 * The one thing deliberately NOT here is the Task's chat list: that lives in
 * the child below, which only mounts once there IS a selection. A Task can have
 * many terminal tiles open at once and a chat record's `updatedAt` bumps on
 * every streaming tick, so subscribing each idle tile to the chat slice would
 * re-render every one of them several times a second to decide nothing.
 *
 * The actions stay HERE, above the selection, because quoting into a new chat
 * outlives the selection that started it: it waits for the host's create to
 * land in the projection before opening the tile, and that wait is cancelled
 * when its owner unmounts. Owned by the child, dismissing the control - which
 * every action does - would cancel the open it just asked for.
 */
function TerminalQuoteOverlayLive(props: TerminalQuoteOverlayProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { selection, dismiss } = useTerminalQuoteSelection({
    term: props.term,
    paneRef: props.paneRef,
    menuOpen,
  });
  const actions = useTerminalQuoteActions({
    epicId: props.epicId,
    viewTabId: props.viewTabId,
    terminalId: props.terminalId,
    terminalTitle: props.terminalTitle,
    terminalCwd: props.terminalCwd,
  });

  // Dismissing unmounts the button before Radix reports the list closing, so
  // clear the open flag here rather than waiting on onMenuOpenChange(false).
  const done = useCallback(() => {
    setMenuOpen(false);
    dismiss();
  }, [dismiss]);

  if (selection === null) return null;

  return (
    <TerminalQuoteAction
      actions={actions}
      epicId={props.epicId}
      viewTabId={props.viewTabId}
      terminalHostId={props.terminalHostId}
      selectedText={selection.text}
      anchor={selection.anchor}
      onMenuOpenChange={setMenuOpen}
      onDone={done}
    />
  );
}

function TerminalQuoteAction(props: {
  readonly actions: TerminalQuoteActions;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly terminalHostId: string;
  readonly selectedText: string;
  readonly anchor: TerminalSelectionAnchor;
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly onDone: () => void;
}) {
  const { actions, onDone, selectedText } = props;
  // The terminal is local to its tile's computer, and an agent can read only
  // the terminals on its own.
  const recipients = useSendToRecipients({
    epicId: props.epicId,
    viewTabId: props.viewTabId,
    sourceHostId: props.terminalHostId,
  });
  const sendToChat = useCallback(
    (chatId: string) => {
      actions.quoteToChat(chatId, selectedText);
      onDone();
    },
    [actions, onDone, selectedText],
  );
  const sendToNewChat = useCallback(() => {
    actions.quoteToNewChat(selectedText);
    onDone();
  }, [actions, onDone, selectedText]);

  return (
    <TerminalQuoteControl
      epicId={props.epicId}
      anchor={props.anchor}
      recipients={recipients}
      onSendToChat={sendToChat}
      onSendToNewChat={sendToNewChat}
      onMenuOpenChange={props.onMenuOpenChange}
    />
  );
}
