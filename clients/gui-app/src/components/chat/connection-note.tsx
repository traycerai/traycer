import { use, type ReactNode } from "react";
import type { ExternalMessageNote } from "@traycer/protocol/persistence/epic/outside-conversation";
import { chatFindMessageSenderUnitId } from "@/components/chat/chat-find";
import {
  externalNoteSentence,
  externalSenderOwnName,
} from "@/components/chat/external-sender-label";
import { NewestConnectionNotesContext } from "@/components/chat/newest-connection-notes";
import type { EndedConnection } from "@/components/chat/segments/connector-ended";
import { ConnectorProposalLive } from "@/components/chat/segments/connector-proposal-live";
import { CourierBotBubble } from "@/components/courier/courier-cards";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** The bot's own word on what became of a connection it hears a service through. */
export function ConnectionNote(props: {
  readonly messageId: string;
  readonly external: NonNullable<ChatMessage["externalMessage"]>;
  readonly note: ExternalMessageNote;
}): ReactNode {
  const { messageId, external, note } = props;
  const courierSkin = useCourierSkin();
  const newest = use(NewestConnectionNotesContext).has(messageId);
  const { words } = externalNoteSentence(external, note, "", "");
  const sentence = (
    <p
      className="m-0 wrap-anywhere"
      data-chat-find-unit={chatFindMessageSenderUnitId(messageId)}
    >
      {words}
    </p>
  );
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-2.5 text-foreground">
      {courierSkin ? (
        <CourierBotBubble
          ref={null}
          focusable={false}
          pointerBubbles
          fills={false}
        >
          {sentence}
        </CourierBotBubble>
      ) : (
        sentence
      )}
      {newest && note.kind === "events_ended" ? (
        <ConnectionCard
          messageId={messageId}
          sender={external.sender}
          reason={note.reason}
          at={note.at}
        />
      ) : null}
    </div>
  );
}

/** It follows the connection, and offers the way back while there is one. */
function ConnectionCard(props: {
  readonly messageId: string;
  readonly sender: NonNullable<ChatMessage["externalMessage"]>["sender"];
  readonly reason: EndedConnection["reason"];
  readonly at: number;
}): ReactNode {
  const { messageId, sender, reason, at } = props;
  return (
    <ConnectorProposalLive
      blockId={messageId}
      catalogueId={sender.provider}
      ended={{ reason, at, byName: externalSenderOwnName(sender) }}
      dismissed={false}
      repository={undefined}
      place={undefined}
      environmentResolver={undefined}
      connect={undefined}
      dismiss={undefined}
    />
  );
}
