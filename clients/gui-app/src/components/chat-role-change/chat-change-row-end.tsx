import { useRef, useState, type ReactNode } from "react";
import { AskBeforeChange } from "@/components/chat-role-change/ask-before-change";
import {
  ChangeTo,
  ChangeToSheet,
} from "@/components/chat-role-change/change-to";
import {
  ChangeToButton,
  ChangingDots,
  Note,
  RowEndLine,
  TryAgain,
} from "@/components/chat-role-change/row-end-parts";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import {
  useChatOnComputer,
  useOfferedPlaces,
  type ChatOnComputer,
} from "@/components/chat-role-change/use-offered-places";
import { useSameChangeAgain } from "@/components/chat-role-change/use-same-change-again";
import type { PhoneRow } from "@/components/migration-lesson/before-now-view";
import type { OverlayActivation } from "@/components/ui/overlay-focus-return";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { refuseWhileOff } from "@/lib/chat-role-change/change-chat-role";
import { refusalWords } from "@/lib/chat-role-change/refusal-words";
import {
  standingOf,
  useChatChange,
  type ChangeOnItsWay,
  type Refusal,
  type RefusedChange,
} from "@/lib/chat-role-change/role-change-store";
import {
  useComputerIsOff,
  type OfferedPlace,
} from "@/lib/chat-role-change/supported-changes";
import { workerThreadPlace } from "@/lib/chat-role-change/worker-thread-place";
import { displayTitle } from "@/lib/display-title";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** A change that was sent takes long after this. */
const LONG_AFTER_MS = 10_000;

/**
 * "Change to…" at the end of a chat's row, and how its last press went. On a
 * phone a tap on the row stands in for the button.
 */
export function ChatChangeRowEnd(props: {
  readonly chatId: string;
  readonly phone: PhoneRow | null;
  readonly onSay: (() => void) | null;
}): ReactNode {
  const row = useChatOnComputer(props.chatId);
  return row === null ? null : (
    <RowEnd {...row} phone={props.phone} onSay={props.onSay} />
  );
}

/** What was chosen from the list, and the button that opened the list. */
interface Chosen {
  readonly place: ChatRolePlace;
  readonly button: OverlayActivation | null;
}

interface RowEndProps extends ChatOnComputer {
  readonly phone: PhoneRow | null;
  /** The row is about to say how a press went. */
  readonly onSay: (() => void) | null;
}

function RowEnd(props: RowEndProps): ReactNode {
  const { epicId, chat, hostId, phone } = props;
  const change = useChatChange(epicId, chat);
  const end = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const onItsWay = change?.kind === "on-its-way" ? change : null;
  const refused = change?.kind === "refused" ? change : null;
  const takesLong = useTakesLong(onItsWay);
  const isUnderName = phone !== null && (refused !== null || takesLong);
  return (
    <RowEndLine ref={end} underName={isUnderName ? phone.nameStart : null}>
      {onItsWay === null ? null : (
        <OnItsWay takesLong={takesLong} hostId={hostId} />
      )}
      {refused === null ? null : (
        <RefusalNote chat={chat} refusal={refused.refusal} />
      )}
      {onItsWay !== null && phone === null ? null : (
        <ChangeButton
          {...props}
          isChanging={onItsWay !== null}
          refused={refused}
          onChoose={setChosen}
          // The button goes, and would take the focus with it.
          onTryAgain={() => {
            end.current?.focus();
          }}
        />
      )}
      {chosen === null ? null : (
        <AskBeforeChange
          {...props}
          place={chosen.place}
          returnFocusTo={chosen.button}
          onClose={() => {
            setChosen(null);
          }}
        />
      )}
    </RowEndLine>
  );
}

function useTakesLong(change: ChangeOnItsWay | null): boolean {
  const sentAt = change?.sentAt ?? null;
  return useDeadlineReached(sentAt === null ? null : sentAt + LONG_AFTER_MS);
}

function RefusalNote(props: {
  readonly chat: ChatProjection;
  readonly refusal: Refusal;
}): ReactNode {
  const { chat, refusal } = props;
  const computer = useComputerName(refusal.hostId);
  return <Note>{refusalWords(refusal, { computer, chat })}</Note>;
}

function OnItsWay(props: {
  readonly takesLong: boolean;
  readonly hostId: string;
}): ReactNode {
  const isOff = useComputerIsOff(props.hostId);
  const computer = hostLabelAtSentenceStart(useComputerName(props.hostId));
  if (props.takesLong)
    return (
      <Note>
        This chat is being changed{isOff ? `. ${computer} is offline` : null}
      </Note>
    );
  return <ChangingDots />;
}

function ChangeButton(
  props: RowEndProps & {
    readonly isChanging: boolean;
    readonly refused: RefusedChange | null;
    readonly onChoose: (chosen: Chosen) => void;
    readonly onTryAgain: () => void;
  },
): ReactNode {
  const { epicId, chat, hostId, phone, refused, onSay } = props;
  const offered = useOfferedPlaces(props);
  const isOff = useComputerIsOff(hostId);
  const again = useSameChangeAgain(props, refused);
  const task = useOpenEpicHandle();
  const button = useRef<HTMLButtonElement>(null);
  if (offered === null || chat.chatKind === undefined) return null;
  const name = displayTitle(chat.title, chat.chatKind);
  const tryAgain =
    again === null ? null : (
      <TryAgain
        name={name}
        onClick={() => {
          props.onTryAgain();
          onSay?.();
          again();
        }}
      />
    );
  const choose = (to: OfferedPlace, opener: HTMLElement | null): void => {
    const place =
      to === "thread"
        ? workerThreadPlace(task.store.getState(), chat.id)
        : { kind: to };
    if (place === null) return;
    // Only a focus that is seen brings the button into view again.
    const focusVisible =
      document.activeElement?.matches(":focus-visible") ?? false;
    props.onChoose({
      place,
      button: opener === null ? null : { opener, focusVisible },
    });
  };
  const pressInstead = isOff
    ? () => {
        onSay?.();
        refuseWhileOff(epicId, hostId, chat);
      }
    : null;
  if (phone !== null)
    return (
      <>
        {tryAgain}
        <ChooseAgain name={name} refused={refused} tap={phone.opens} />
        <ChangeToSheet
          // An open list closes when the chat moves or its computer goes off.
          key={JSON.stringify([standingOf(chat), isOff])}
          chat={chat}
          offered={offered}
          tap={phone.opens}
          canOpen={!props.isChanging}
          onChoose={choose}
          onPressInstead={pressInstead}
        />
      </>
    );
  const seenBesideReason = tryAgain === null ? "always" : "when-lit";
  const seen = refused === null ? "when-pointed-at" : seenBesideReason;
  const list = (
    <ChangeTo
      // An open list closes when the chat moves.
      key={standingOf(chat)}
      chat={chat}
      offered={offered}
      onChoose={(to) => {
        choose(to, button.current);
      }}
      onPressInstead={pressInstead}
    >
      {refused === null || refused.place !== null ? (
        <ChangeToButton ref={button} name={name} seen={seen} />
      ) : (
        <TryAgain ref={button} name={name} />
      )}
    </ChangeTo>
  );
  return (
    <>
      {tryAgain}
      {list}
    </>
  );
}

/** "Try again" where nothing was chosen yet: it does what a tap on the row does. */
function ChooseAgain(props: {
  readonly name: string;
  readonly refused: RefusedChange | null;
  readonly tap: PhoneRow["opens"];
}): ReactNode {
  if (props.refused === null || props.refused.place !== null) return null;
  return (
    <TryAgain
      name={props.name}
      onClick={(event) => {
        props.tap.current?.(event.currentTarget);
      }}
    />
  );
}
