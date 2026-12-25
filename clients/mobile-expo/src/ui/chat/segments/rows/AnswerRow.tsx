import { memo } from "react";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { YOU } from "../../quote";
import { Beside, PersonName, useAnswerer } from "../authors";
import { RequestAnswerBody } from "../cards";
import { useTranscript, useTranscriptState } from "../context";
import type { MessageRow } from "../items";
import { Bubble } from "./Bubble";

/** A person's answer to a request, where it stands apart from its card. */
export const AnswerRow = memo(function AnswerRow({
  item,
}: {
  item: MessageRow;
}) {
  const { hold } = useTranscript();
  const { focused } = useTranscriptState();
  const { message } = item;
  const answerer = useAnswerer(message);
  const side = answerer === null ? "sent" : "received";
  const beside = focused && answerer !== null;
  const at = sentAt(message);
  return (
    <Beside on={beside}>
      <Bubble
        id={item.key}
        side={side}
        at={at}
        joinTop={false}
        joinBottom={false}
        faded={false}
        label={null}
        onHold={(pageY) =>
          hold({
            message,
            segment: null,
            author: answerer?.name ?? YOU,
            text: message.content,
            at,
            reactTo: null,
            pageY,
          })
        }
        above={
          answerer !== null && (
            <PersonName person={answerer} from={null} beside={beside} />
          )
        }
        under={null}
        bare={false}
      >
        <RequestAnswerBody message={message} side={side} />
      </Bubble>
    </Beside>
  );
});

function sentAt(message: ChatMessage): number {
  return message.sentAt ?? message.createdAt;
}
