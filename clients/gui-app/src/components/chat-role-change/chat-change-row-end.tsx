import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { AskBeforeChange } from "@/components/chat-role-change/ask-before-change";
import {
  ChangeTo,
  ChangeToSheet,
} from "@/components/chat-role-change/change-to";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import {
  useOfferedPlaces,
  type ChatOnComputer,
} from "@/components/chat-role-change/use-offered-places";
import { useSameChangeAgain } from "@/components/chat-role-change/use-same-change-again";
import type { PhoneRow } from "@/components/migration-lesson/before-now-view";
import { chatRow } from "@/components/task-bots/chat-rows";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { OverlayActivation } from "@/components/ui/overlay-focus-return";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { useEpicStore } from "@/hooks/use-epic-store";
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
import { cn } from "@/lib/utils";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** A change that was sent takes long after this. */
const LONG_AFTER_MS = 10_000;

/**
 * Takes no room from the name until the row is pointed at, or lit. Where there
 * is no pointer or little room, only a lit row has it.
 */
const UNSEEN_UNTIL_POINTED_AT =
  "not-group-hover/chat-row:not-group-data-lit/chat-row:not-focus-visible:not-aria-expanded:absolute not-group-hover/chat-row:not-group-data-lit/chat-row:not-focus-visible:not-aria-expanded:opacity-0 @max-2xl:not-group-data-lit/chat-row:hidden pointer-coarse:not-group-data-lit/chat-row:hidden";

/** Beside "Try again", which must not move away from the pointer. */
const UNSEEN_UNTIL_LIT = "not-group-data-lit/chat-row:hidden";

/**
 * "Change to…" at the end of a chat's row, and how its last press went. On a
 * phone a tap on the row stands in for the button.
 */
export function ChatChangeRowEnd(props: {
  readonly chatId: string;
  readonly phone: PhoneRow | null;
  readonly onSay: (() => void) | null;
}): ReactNode {
  const epicId = useEpicStore((state) => state.epicId);
  const chat = useEpicStore((state) => chatRow(state.chats.byId, props.chatId));
  return chat === null || chat.hostId === null ? null : (
    <RowEnd
      epicId={epicId}
      chat={chat}
      hostId={chat.hostId}
      phone={props.phone}
      onSay={props.onSay}
    />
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
    <div
      ref={end}
      tabIndex={-1}
      style={isUnderName ? { paddingLeft: phone.nameStart } : undefined}
      className={cn(
        "outline-none ml-auto flex min-w-0 items-center gap-2 pr-2 text-muted-foreground empty:hidden @max-2xl:flex-wrap @max-2xl:justify-end @max-2xl:pl-2",
        isUnderName && "basis-full flex-wrap pb-2 @max-2xl:justify-start",
      )}
    >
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
    </div>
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
  return (
    <Note>
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant="typing"
      />
      <span className="sr-only">Changing</span>
    </Note>
  );
}

function Note(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span role="status" className="min-w-0 text-ui-xs">
      {props.children}
    </span>
  );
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
        <Button
          ref={button}
          type="button"
          variant="outline"
          size="xs"
          aria-label={`Change to… ${name}`}
          className={cn(
            "my-0.5",
            refused === null && UNSEEN_UNTIL_POINTED_AT,
            tryAgain !== null && UNSEEN_UNTIL_LIT,
          )}
        >
          Change to…
        </Button>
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

function TryAgain({
  name,
  ...props
}: { readonly name: string } & ComponentProps<typeof Button>): ReactNode {
  return (
    <Button
      type="button"
      variant="underlined"
      size="inline-xs"
      aria-label={`Try again: ${name}`}
      {...props}
    >
      Try again
    </Button>
  );
}
