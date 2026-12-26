import { use, useCallback, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatDockStatus } from "@/components/chat/chat-lower-dock";
import {
  ComposerCompositionContext,
  reportChatTileComposing,
} from "@/components/chat/composer/composer-composition";
import {
  OpeningChatComposerOwner,
  type OpeningComposerPreLive,
} from "@/components/chat/composer/restored-chat-composer";
import { RestoredComposerContext } from "@/components/chat/composer/restored-chat-composer-context";
import { SandboxReadyLineRoom } from "@/components/composer/sandbox-setup-line";
import { OpeningBotContext } from "@/components/courier/use-courier-chat";
import {
  openingPreviews,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import { OpeningTranscript } from "@/components/epic-canvas/renderers/chat-tile-opening-body";
import type { RestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import type { OpeningRows } from "@/stores/chats/rendered-messages";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";

const EMPTY_BOX_PLACEHOLDER = "Write your next message";
const SEND_OFF_REASON = "You can send once your first message is delivered";

/** The first message, as it was sent. */
export interface FirstMessage {
  readonly messageId: string;
  readonly content: JsonContent;
  readonly annotations: OpeningRows["message"]["attachments"];
  readonly settings: ChatRunSettings;
  readonly createdAt: number;
}

/** The box's text and caret, kept outside the view that draws it. */
export interface NextMessageBox {
  readonly read: () => {
    readonly typed: JsonContent | null;
    readonly selection: DraftSelection | null;
  } | null;
  readonly hold: (typed: JsonContent) => void;
  readonly holdSelection: (selection: DraftSelection) => void;
}

/**
 * A chat whose first message waits for a computer: the message, what is
 * happening to it, and a box to write the next one in, each where the
 * delivered chat draws its own.
 */
export function OpeningChatView(props: {
  readonly chat: OpeningChat & { readonly userId: string };
  readonly viewTabId: string;
  readonly instanceId: string;
  readonly isActive: boolean;
  /** Keep its identity while the message is the same: the rows are made from it. */
  readonly message: FirstMessage;
  /** The sandbox start and delivery, above the first message. */
  readonly status: ReactNode;
  /** Notices about the next message, on its box. */
  readonly notices: ReactNode;
  /** The computer it waits for, under the box. */
  readonly computer: ReactNode;
  /** Keep its identity while the box is the same: another one mounts its editor again. */
  readonly nextMessage: NextMessageBox;
  /** The message is still to be delivered: Send says that it waits for it. */
  readonly stillGoesOut: boolean;
  readonly testId: string;
}): ReactNode {
  const { chat, viewTabId, instanceId, isActive, message, computer } = props;
  const { nextMessage, stillGoesOut } = props;
  const { epicId, chatId, hostId } = chat;
  const { settings } = message;
  const tile = useMemo<StartupChatTile>(
    () => ({ epicId, chatId, viewTabId, tileInstanceId: instanceId }),
    [chatId, epicId, instanceId, viewTabId],
  );
  const rows = useMemo(
    () => firstMessageRows(message, chat.userId),
    [chat.userId, message],
  );
  const [previews] = useState(() => openingPreviews(rows.message));
  const openingBot = useMemo(
    () => ({ chatId, hostId, previews }),
    [chatId, hostId, previews],
  );
  const reportComposing = useCallback(
    (composing: boolean) => reportChatTileComposing(instanceId, composing),
    [instanceId],
  );
  const restoredDraft = useMemo(() => unsentDraft(nextMessage), [nextMessage]);
  const preLive = useMemo<OpeningComposerPreLive>(
    () => ({
      isActive,
      settingsSeed: settings,
      workspaceControls: computer,
      onSubmitMessage: null,
      topSpacing: "normal",
      restoredDraft,
      sendDisabled: true,
      sendDisabledHint: stillGoesOut ? SEND_OFF_REASON : null,
      sendDisabledNotice: "tooltip",
      activeTurnStatus: null,
      stopDisabled: true,
    }),
    [computer, isActive, restoredDraft, settings, stillGoesOut],
  );
  return (
    // `contain-layout`: the box's sheet for a long message is laid out against
    // this view, as a chat's is.
    <div
      className="relative h-full min-h-0 contain-layout [anchor-scope:--restored-chat-pane]"
      data-testid={props.testId}
    >
      <OpeningBotContext value={openingBot}>
        <ComposerCompositionContext value={reportComposing}>
          <OpeningChatComposerOwner
            tile={tile}
            hostId={hostId}
            preLive={preLive}
            topJoin={null}
            routeMatches
            presented
            liveReadOnly={false}
            composing={false}
          >
            <OpeningMessage
              chat={chat}
              rows={rows}
              status={props.status}
              notices={props.notices}
            />
          </OpeningChatComposerOwner>
        </ComposerCompositionContext>
      </OpeningBotContext>
    </div>
  );
}

function OpeningMessage(props: {
  readonly chat: OpeningChat;
  readonly rows: OpeningRows;
  readonly status: ReactNode;
  readonly notices: ReactNode;
}): ReactNode {
  const { chat, rows, status, notices } = props;
  const owner = use(RestoredComposerContext);
  const dockRows = owner?.dockRows ?? null;
  return (
    <>
      <OpeningTranscript
        chat={chat}
        opening={rows}
        liveDrawn={false}
        firstMessageHeader={
          <SandboxReadyLineRoom>{status}</SandboxReadyLineRoom>
        }
        dock={owner?.dock ?? null}
        dockRows={null}
      />
      {dockRows === null || notices === null
        ? null
        : createPortal(<ChatDockStatus>{notices}</ChatDockStatus>, dockRows)}
    </>
  );
}

/** The first message, drawn from here as the delivered chat will draw it. */
function firstMessageRows(message: FirstMessage, userId: string): OpeningRows {
  const { messageId, content, annotations, settings, createdAt } = message;
  return {
    message: {
      messageId,
      content,
      attachments: [
        ...buildAttachmentsFromJSONContent(content),
        ...annotations,
      ],
      settings,
      timestamp: createdAt,
      sender: { type: "user", userId },
    },
    followUps: [],
  };
}

const mayAlwaysEdit = (): boolean => true;

function unsentDraft(box: NextMessageBox): RestoredChatDraft {
  const kept = box.read();
  return {
    mayEdit: mayAlwaysEdit,
    unsent: {
      start: kept?.typed ?? null,
      startSelection: kept?.selection ?? null,
      hold: box.hold,
      holdSelection: box.holdSelection,
      placeholder: EMPTY_BOX_PLACEHOLDER,
      sendOnly: true,
    },
  };
}
