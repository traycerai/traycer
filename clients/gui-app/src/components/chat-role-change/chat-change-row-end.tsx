import { useRef, type ComponentProps, type ReactNode } from "react";
import {
  ChangeTo,
  ChangeToSheet,
} from "@/components/chat-role-change/change-to";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import type { PhoneRow } from "@/components/migration-lesson/before-now-view";
import { wholeChatList } from "@/components/migration-lesson/use-lesson-rows";
import { chatRow } from "@/components/task-bots/chat-rows";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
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
  type Refusal,
  type RefusedChange,
} from "@/lib/chat-role-change/role-change-store";
import {
  isOwnWorker,
  offeredPlaces,
  useComputerIsOff,
  useLacksRoleChange,
  useSupportedChanges,
  type OfferedPlace,
} from "@/lib/chat-role-change/supported-changes";
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";
import { displayTitle } from "@/lib/display-title";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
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

/**
 * "Change to…" at the end of a chat's row, and how its last press went. On a
 * phone a tap on the row stands in for the button.
 */
export function ChatChangeRowEnd(props: {
  readonly chatId: string;
  readonly phone: PhoneRow | null;
}): ReactNode {
  const epicId = useEpicStore((state) => state.epicId);
  const chat = useEpicStore((state) => chatRow(state.chats.byId, props.chatId));
  return chat === null || chat.hostId === null ? null : (
    <RowEnd
      epicId={epicId}
      chat={chat}
      hostId={chat.hostId}
      phone={props.phone}
    />
  );
}

interface RowEndProps {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
  readonly phone: PhoneRow | null;
}

function RowEnd(props: RowEndProps): ReactNode {
  const { epicId, chat, hostId, phone } = props;
  const change = useChatChange(epicId, chat);
  const end = useRef<HTMLDivElement>(null);
  const onItsWay = change?.kind === "on-its-way" ? change : null;
  const refused = change?.kind === "refused" ? change : null;
  const sentAt = onItsWay?.sentAt ?? null;
  const takesLong = useDeadlineReached(
    sentAt === null ? null : sentAt + LONG_AFTER_MS,
  );
  const isUnderName = phone !== null && (refused !== null || takesLong);
  return (
    <div
      ref={end}
      tabIndex={-1}
      style={isUnderName ? { paddingLeft: phone.nameStart } : undefined}
      className={cn(
        "flex min-w-0 items-center gap-2 pr-2 text-muted-foreground outline-none empty:hidden",
        isUnderName
          ? "basis-full flex-wrap pb-2"
          : "ml-auto @max-2xl:flex-wrap @max-2xl:justify-end @max-2xl:pl-2",
      )}
    >
      {onItsWay === null ? null : (
        <OnItsWay takesLong={takesLong} hostId={hostId} />
      )}
      {refused === null ? null : <RefusalNote refusal={refused.refusal} />}
      {onItsWay !== null && phone === null ? null : (
        <ChangeButton
          {...props}
          isChanging={onItsWay !== null}
          refused={refused}
          // The button goes, and would take the focus with it.
          onPress={() => {
            end.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function RefusalNote({ refusal }: { readonly refusal: Refusal }): ReactNode {
  const computer = useComputerName(refusal.hostId);
  return <Note>{refusalWords(refusal, { computer })}</Note>;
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
    readonly onPress: () => void;
  },
): ReactNode {
  const { epicId, chat, hostId, phone, refused } = props;
  const offered = useOfferedPlaces(props);
  const isOff = useComputerIsOff(hostId);
  const wayTo = useRoleChangeWay();
  if (offered === null || chat.chatKind === undefined) return null;
  const { id, chatKind } = chat;
  const changeTo = (place: ChatRolePlace): void => {
    const chats = [{ id, kind: chatKind }];
    if (phone === null) props.onPress();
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
  // An open list closes when the chat moves or its computer goes off.
  const listKey = JSON.stringify([standingOf(chat), isOff]);
  const pressInstead = isOff
    ? () => {
        refuseWhileOff(epicId, hostId, chat);
      }
    : null;
  if (phone !== null)
    return (
      <>
        {tryAgain}
        <ChooseAgain name={name} refused={again} tap={phone.opens} />
        <ChangeToSheet
          key={listKey}
          chat={chat}
          tap={phone.opens}
          canOpen={!props.isChanging}
          onChoose={changeTo}
          onPressInstead={pressInstead}
        />
      </>
    );
  const list = (
    <ChangeTo
      key={listKey}
      chat={chat}
      onChoose={changeTo}
      onPressInstead={pressInstead}
    >
      {again === null || place !== null ? (
        <Button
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
        <TryAgain name={name} />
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
      onClick={() => {
        props.tap.current?.();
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

/**
 * What the list of the chat offers, `null` where it has no button. Nothing yet
 * for a computer that is off and was not asked before.
 */
function useOfferedPlaces({
  epicId,
  chat,
  hostId,
}: Omit<RowEndProps, "phone">): readonly OfferedPlace[] | null {
  const supported = useSupportedChanges(epicId, hostId);
  const isOff = useComputerIsOff(hostId);
  const lacksChange = useLacksRoleChange(hostId);
  const powers = useChatRowPowers(chat.id, hostId);
  const mayEdit = isEditableRole(useEpicPermissionRole());
  const isAssistants = useIsAssistantTask(epicId);
  const isListWhole = useEpicStore((state) => wholeChatList(state) !== null);
  if (
    !isOwnWorker(chat) ||
    powers !== "full" ||
    !mayEdit ||
    isAssistants ||
    // Nothing is sent to a computer that is off, so there it does not matter.
    (!isListWhole && !isOff)
  )
    return null;
  if (supported === null) return isOff && !lacksChange ? [] : null;
  const offered = offeredPlaces(supported, "agent");
  return offered.length === 0 ? null : offered;
}
