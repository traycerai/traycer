import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  type ReactNode,
} from "react";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import {
  ChangeThisTo,
  ChooseList,
} from "@/components/chat-choices/choose-list";
import {
  chatToChoose,
  useChoosingAround,
} from "@/components/chat-choices/use-choosing";
import { focusList } from "@/components/chat-role-change/focus-list";
import {
  ChangeToButton,
  ChangingDots,
  Note,
  RowEndLine,
  TryAgain,
} from "@/components/chat-role-change/row-end-parts";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import type {
  PhoneRow,
  PhoneTap,
} from "@/components/migration-lesson/before-now-view";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  NO_ANSWER,
  type NotChosen,
} from "@/lib/chat-choices/chat-choices-store";
import { waitingName } from "@/lib/chat-choices/choice-words";
import { refusalWords } from "@/lib/chat-role-change/refusal-words";

/**
 * "Change to…" at the end of a chat's row while the task migrates, and how its
 * last press went. On a phone a tap on the row stands in for the button.
 */
export function ChooseRowEnd(props: {
  readonly chatId: string;
  readonly phone: PhoneRow | null;
}): ReactNode {
  const { chatId, phone } = props;
  const choosing = useChoosingAround();
  const { listOf, sought, task, way } = choosing;
  const end = useRef<HTMLDivElement>(null);
  const isOnItsWay = task.onTheWay.has(chatId);
  const takeFocus = useEffectEvent(() => {
    // An open list has it, also where its row stands anew.
    if (listOf !== chatId && hasNoFocus())
      end.current?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (isOnItsWay || sought?.chatId === chatId) takeFocus();
  }, [chatId, isOnItsWay, sought]);
  const notChosen = task.notChosen.get(chatId) ?? null;
  const chat = isOnItsWay ? null : chatToChoose(choosing, chatId);
  if (!isOnItsWay && notChosen === null && chat === null) return null;
  const underName = notChosen === null ? undefined : phone?.nameStart;
  return (
    <RowEndLine ref={end} underName={underName ?? null}>
      {isOnItsWay ? <ChangingDots /> : null}
      {notChosen === null ? null : (
        <Reason notChosen={notChosen} hostId={way?.hostId ?? ""} />
      )}
      {chat === null ? null : (
        <Choose chat={chat} phone={phone} notChosen={notChosen} />
      )}
    </RowEndLine>
  );
}

/**
 * What was pressed took it along, or cannot be used any more. The window has it
 * then, or nothing.
 */
function hasNoFocus(): boolean {
  const at = document.activeElement;
  return (
    at === null ||
    at === document.body ||
    at.matches("[role=dialog], :disabled")
  );
}

function Reason(props: {
  readonly notChosen: NotChosen;
  readonly hostId: string;
}): ReactNode {
  const { hostId, notChosen } = props;
  const computer = useComputerName(hostId);
  return (
    <Note>
      {refusalWords(
        { ...notChosen.cause, hostId },
        { computer, chat: { external: null } },
      )}
    </Note>
  );
}

/** Whether the same press can end otherwise now. */
function canTryAgain({ cause: { reason } }: NotChosen): boolean {
  return reason === NO_ANSWER || reason === "changed-since-asked";
}

function Choose(props: {
  readonly chat: ChatDuringMigration;
  readonly phone: PhoneRow | null;
  readonly notChosen: NotChosen | null;
}): ReactNode {
  const { chat, phone, notChosen } = props;
  const { chatId } = chat;
  const { choose, listOf, onListChange, task } = useChoosingAround();
  // One press at a time.
  const isBusy = task.onTheWay.size > 0;
  const name = waitingName(chat);
  const again = notChosen !== null && canTryAgain(notChosen) ? notChosen : null;
  const seenBesideReason = again === null ? "always" : "when-lit";
  return (
    <>
      {again === null ? null : (
        <TryAgain
          name={name}
          disabled={isBusy}
          onClick={() => {
            choose(chatId, again.wanted);
          }}
        />
      )}
      {phone === null ? (
        <Popover
          open={listOf === chatId}
          onOpenChange={(open) => {
            onListChange(open ? chatId : null);
          }}
        >
          <PopoverTrigger asChild>
            <ChangeToButton
              name={name}
              seen={notChosen === null ? "when-pointed-at" : seenBesideReason}
              disabled={isBusy}
            />
          </PopoverTrigger>
          <PopoverContent
            align="end"
            layout="bare"
            aria-label={`Change ${name} to`}
            className="w-[min(90vw,20rem)]"
            onOpenAutoFocus={focusList}
          >
            <p className="px-3 pt-2.5 font-semibold">
              <ChangeThisTo chat={chat} />
            </p>
            <ChooseList chat={chat} />
          </PopoverContent>
        </Popover>
      ) : (
        <OpensOnTap
          tap={phone.opens}
          onTap={
            isBusy
              ? null
              : () => {
                  onListChange(chatId);
                }
          }
        />
      )}
    </>
  );
}

/** Makes a tap on the row do it. `null`: the tap only lights the row. */
function OpensOnTap(props: {
  readonly tap: PhoneRow["opens"];
  readonly onTap: PhoneTap | null;
}): ReactNode {
  const { onTap, tap } = props;
  useImperativeHandle<PhoneTap | null, PhoneTap | null>(tap, () => onTap);
  return null;
}
