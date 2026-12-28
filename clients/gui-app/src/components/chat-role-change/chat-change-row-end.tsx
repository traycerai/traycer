import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { AskBeforeChange } from "@/components/chat-role-change/ask-before-change";
import { ChangeTo } from "@/components/chat-role-change/change-to";
import { useChangeTo } from "@/components/chat-role-change/use-change-to";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import {
  useOfferedPlaces,
  type ChatOnComputer,
} from "@/components/chat-role-change/use-offered-places";
import { chatRow } from "@/components/task-bots/chat-rows";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { OverlayActivation } from "@/components/ui/overlay-focus-return";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { useEpicStore } from "@/hooks/use-epic-store";
import { refuseWhileOff } from "@/lib/chat-role-change/change-chat-role";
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
import { useComputerIsOff } from "@/lib/chat-role-change/supported-changes";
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

/** "Change to…" at the end of a chat's row, and how its last press went. */
export function ChatChangeRowEnd(props: {
  readonly chatId: string;
}): ReactNode {
  const epicId = useEpicStore((state) => state.epicId);
  const chat = useEpicStore((state) => chatRow(state.chats.byId, props.chatId));
  return chat === null || chat.hostId === null ? null : (
    <RowEnd epicId={epicId} chat={chat} hostId={chat.hostId} />
  );
}

/** What was chosen from the list, and the button that opened the list. */
interface Chosen {
  readonly place: ChatRolePlace;
  readonly button: OverlayActivation | null;
}

function RowEnd(props: ChatOnComputer): ReactNode {
  const { epicId, chat, hostId } = props;
  const change = useChatChange(epicId, chat);
  const end = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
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
            <RefusalNote chat={chat} refusal={change.refusal} />
          )}
          <ChangeButton
            {...props}
            refused={change}
            onChoose={setChosen}
            // The button goes, and would take the focus with it.
            onTryAgain={() => {
              end.current?.focus();
            }}
          />
        </>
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

function RefusalNote(props: {
  readonly chat: ChatProjection;
  readonly refusal: Refusal;
}): ReactNode {
  const { chat, refusal } = props;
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
  props: ChatOnComputer & {
    readonly refused: RefusedChange | null;
    readonly onChoose: (chosen: Chosen) => void;
    readonly onTryAgain: () => void;
  },
): ReactNode {
  const { epicId, chat, hostId, refused } = props;
  const offered = useOfferedPlaces(props);
  const isOff = useComputerIsOff(hostId);
  const changeTo = useChangeTo(props);
  const task = useOpenEpicHandle();
  const button = useRef<HTMLButtonElement>(null);
  if (offered === null || chat.chatKind === undefined) return null;
  const name = displayTitle(chat.title, chat.chatKind);
  const again =
    refused !== null && canTryAgain(refused.refusal) ? refused : null;
  const place = again?.place ?? null;
  const tryAgain =
    place !== null && (isOff || offered.some((each) => each === place.kind)) ? (
      <TryAgain
        name={name}
        // Asked when it was pressed first, and this is the same change.
        onClick={() => {
          props.onTryAgain();
          changeTo(place);
        }}
      />
    ) : null;
  const list = (
    <ChangeTo
      // An open list closes when the chat moves.
      key={standingOf(chat)}
      chat={chat}
      offered={offered}
      onChoose={(to) => {
        const chosen =
          to === "thread"
            ? workerThreadPlace(task.store.getState(), chat.id)
            : { kind: to };
        if (chosen === null) return;
        const opener = button.current;
        // Only a focus that is seen brings the button into view again.
        const focusVisible =
          document.activeElement?.matches(":focus-visible") ?? false;
        props.onChoose({
          place: chosen,
          button: opener === null ? null : { opener, focusVisible },
        });
      }}
      onPressInstead={
        isOff
          ? () => {
              refuseWhileOff(epicId, hostId, chat);
            }
          : null
      }
    >
      {again === null || place !== null ? (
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
