import { useRef, type ComponentProps, type ReactNode } from "react";
import { ChangePickedTo } from "@/components/chat-role-change/change-picked-to";
import { ChangeTo } from "@/components/chat-role-change/change-to";
import type { ChatPicking } from "@/components/chat-role-change/use-chat-picking";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import { chatRow } from "@/components/task-bots/chat-rows";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  changeChatRole,
  refuseWhileOff,
} from "@/lib/chat-role-change/change-chat-role";
import {
  canTryAgain,
  refusalWords,
} from "@/lib/chat-role-change/refusal-words";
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
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";
import { displayTitle } from "@/lib/display-title";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { countOf } from "@/lib/task-bots/bot-rules-copy";
import { cn } from "@/lib/utils";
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

/** "Change to…" at the end of a chat's row, and how its last press went. */
export function ChatChangeRowEnd(props: {
  readonly chatId: string;
  readonly picking: ChatPicking;
}): ReactNode {
  const epicId = useEpicStore((state) => state.epicId);
  const chat = useEpicStore((state) => chatRow(state.chats.byId, props.chatId));
  return chat === null || chat.hostId === null ? null : (
    <RowEnd
      epicId={epicId}
      chat={chat}
      hostId={chat.hostId}
      picking={props.picking}
    />
  );
}

interface RowEndProps {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly picking: ChatPicking;
}

function RowEnd(props: RowEndProps): ReactNode {
  const { epicId, chat, hostId } = props;
  const change = useChatChange(epicId, chat);
  const end = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={end}
      tabIndex={-1}
      className="outline-none ml-auto flex min-w-0 items-center gap-2 pr-2 text-muted-foreground empty:hidden @max-2xl:flex-wrap @max-2xl:justify-end @max-2xl:pl-2"
    >
      {change?.kind === "on-its-way" ? (
        <OnItsWay sentAt={change.sentAt} hostId={hostId} />
      ) : (
        <>
          {change === null ? null : (
            <RefusalNote refusal={change.refusal} chat={chat} />
          )}
          <ChangeButton
            {...props}
            refused={change}
            // The button goes, and would take the focus with it.
            onPress={() => {
              end.current?.focus();
            }}
          />
        </>
      )}
    </div>
  );
}

function RefusalNote(props: {
  readonly refusal: Refusal;
  readonly chat: ChatProjection;
}): ReactNode {
  const { refusal, chat } = props;
  const computer = useComputerName(refusal.hostId);
  return <Note>{refusalWords(refusal, { computer, chat })}</Note>;
}

function OnItsWay(props: {
  readonly sentAt: ChangeOnItsWay["sentAt"];
  readonly hostId: string;
}): ReactNode {
  const { sentAt } = props;
  const takesLong = useDeadlineReached(
    sentAt === null ? null : sentAt + LONG_AFTER_MS,
  );
  const isOff = useComputerIsOff(props.hostId);
  const computer = hostLabelAtSentenceStart(useComputerName(props.hostId));
  if (takesLong)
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
    readonly refused: RefusedChange | null;
    readonly onPress: () => void;
  },
): ReactNode {
  const { epicId, chat, hostId, picking, refused } = props;
  const offered = picking.offered.get(chat.id);
  const isOff = useComputerIsOff(hostId);
  const wayTo = useRoleChangeWay();
  if (offered === undefined || chat.chatKind === undefined) return null;
  const { id, chatKind } = chat;
  const changeTo = (place: ChatRolePlace): void => {
    const chats = [{ id, kind: chatKind }];
    props.onPress();
    void changeChatRole({ epicId, hostId, chats, place }, wayTo(hostId));
  };
  const name = displayTitle(chat.title, chatKind);
  const again =
    refused !== null && canTryAgain(refused.refusal) ? refused : null;
  const place = again?.place ?? null;
  const tryAgain =
    place !== null && (isOff || offered.some((each) => each === place.kind)) ? (
      <TryAgain
        name={name}
        onClick={() => {
          changeTo(place);
        }}
      />
    ) : null;
  return (
    <>
      {tryAgain}
      <ListButton
        {...props}
        name={name}
        offered={offered}
        isOff={isOff}
        isAgain={again !== null && place === null}
        className={cn(
          "my-0.5",
          refused === null && UNSEEN_UNTIL_POINTED_AT,
          tryAgain !== null && UNSEEN_UNTIL_LIT,
        )}
        onChoose={changeTo}
      />
    </>
  );
}

/** The button with the list, for all that are picked when the chat is too. */
function ListButton(
  props: RowEndProps & {
    readonly name: string;
    readonly offered: readonly OfferedPlace[];
    readonly isOff: boolean;
    /** It says "Try again", for a chat that no place was chosen for. */
    readonly isAgain: boolean;
    readonly className: string;
    readonly onPress: () => void;
    readonly onChoose: (place: ChatRolePlace) => void;
  },
): ReactNode {
  const { epicId, chat, hostId, picking, name, isOff, isAgain } = props;
  const isPicked = picking.picked.some(({ id }) => id === chat.id);
  const button = (
    <Button
      type="button"
      variant="outline"
      size="xs"
      aria-label={`Change to… ${isPicked ? countOf(picking.picked.length, "chat") : name}`}
      className={props.className}
      onClick={() => {
        if (!isPicked) picking.pickNoOthers(chat.id);
      }}
    >
      Change to…
    </Button>
  );
  return isPicked && !isAgain ? (
    <ChangePickedTo epicId={epicId} picking={picking} onChange={props.onPress}>
      {button}
    </ChangePickedTo>
  ) : (
    <ChangeTo
      // An open list closes when the chat moves or its computer goes off.
      key={JSON.stringify([standingOf(chat), isOff])}
      epicId={epicId}
      chat={chat}
      offered={props.offered}
      onChoose={props.onChoose}
      onPressInstead={
        isOff
          ? () => {
              refuseWhileOff(epicId, hostId, chat);
            }
          : null
      }
    >
      {isAgain ? <TryAgain name={name} /> : button}
    </ChangeTo>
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
