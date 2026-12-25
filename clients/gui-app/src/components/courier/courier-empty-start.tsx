import type { ReactNode } from "react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { BotMascot } from "@/components/task-bots/bot-mascot";

/**
 * A bot conversation with nothing in it yet, in the middle of its tile: the
 * bot's mascot over what the conversation is, and `note` under it when given.
 * The message box stays at the bottom.
 */
export function CourierEmptyStart(props: {
  /** The bot whose mascot is drawn. */
  readonly botChatId: string;
  readonly appearance: ChatAppearance | null;
  readonly title: string;
  readonly note: string | null;
}): ReactNode {
  return (
    <div
      data-testid="courier-empty-start"
      className="my-auto flex w-full flex-col items-center gap-2.5 px-4 pb-15 text-center"
    >
      <BotMascot
        chatId={props.botChatId}
        appearance={props.appearance}
        taskId={null}
        size="lg"
      />
      <b className="max-w-full min-w-0 text-ui font-bold text-foreground [overflow-wrap:anywhere]">
        {props.title}
      </b>
      {props.note === null ? null : (
        <p className="m-0 max-w-100 text-ui-sm text-muted-foreground">
          {props.note}
        </p>
      )}
    </div>
  );
}
