import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { createStore, useStore, type StoreApi } from "zustand";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { Sentence } from "@/components/chat-role-change/role-change-heading";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import { useOfferedPlaces } from "@/components/chat-role-change/use-offered-places";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicStore } from "@/hooks/use-epic-store";
import { changeChatRole } from "@/lib/chat-role-change/change-chat-role";
import { canTryAgain, causeWords } from "@/lib/chat-role-change/refusal-words";
import {
  noticeAfter,
  noticeOf,
  type RoleChangeNotice,
} from "@/lib/chat-role-change/role-change-notice";
import {
  useChatChange,
  useRoleChangeStore,
  type RefusedChange,
} from "@/lib/chat-role-change/role-change-store";
import { useComputerIsOff } from "@/lib/chat-role-change/supported-changes";
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";
import { displayTitle } from "@/lib/display-title";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";

const SHOWN_FOR_MS = 10_000;
const TICK_MS = 200;

/**
 * Says how a change of a chat went, wherever the person has gone since. A window
 * that shows the changes of a task says it itself.
 */
export function RoleChangeNotices(): ReactNode {
  const personId = useCloudChatViewerId();
  return <NoticesOf key={personId} personId={personId} />;
}

function NoticesOf(props: { readonly personId: string }): ReactNode {
  const { personId } = props;
  const [shown, setShown] = useState<RoleChangeNotice | null>(null);
  useEffect(
    () =>
      useRoleChangeStore.subscribe((now, before) => {
        const came = noticeOf(now, before, personId);
        setShown((notice) => noticeAfter(notice, came, now, personId));
      }),
    [personId],
  );
  return shown === null ? null : (
    <EpicSessionContext value={shown.handle}>
      <Notice
        key={`${shown.end.kind}:${String(shown.order)}:${shown.chat.id}`}
        notice={shown}
        onOver={() => {
          setShown((notice) => (notice === shown ? null : notice));
        }}
      />
    </EpicSessionContext>
  );
}

interface NoticeProps {
  readonly notice: RoleChangeNotice;
  readonly onOver: () => void;
}

function Notice(props: NoticeProps): ReactNode {
  const { end } = props.notice;
  return end.kind === "done" ? (
    <Shown {...props} cause={null} tryAgain={null} />
  ) : (
    <Refused {...props} change={end} />
  );
}

function Refused(
  props: NoticeProps & { readonly change: RefusedChange },
): ReactNode {
  const { notice, change, onOver } = props;
  const { epicId } = notice;
  const { refusal } = change;
  const computer = useComputerName(refusal.hostId);
  const tryAgain = useTryAgain(notice, change);
  return (
    <>
      <AskWhatCanChange epicId={epicId} hostIds={[refusal.hostId]} />
      <Shown
        notice={notice}
        cause={causeWords(refusal, { computer, chat: notice.chat })}
        tryAgain={tryAgain}
        onOver={onOver}
      />
    </>
  );
}

/**
 * Makes the refused press again, `null` where that cannot end otherwise, once
 * the refusal is over, and when the task is not open any more.
 */
function useTryAgain(
  { epicId, handle, chat: was }: RoleChangeNotice,
  { refusal, place }: RefusedChange,
): (() => void) | null {
  const { hostId } = refusal;
  const registry = getOpenEpicRegistry();
  const isOpen = useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.peek(epicId) === handle,
  );
  const row = useEpicStore((state) => chatRow(state.chats.byId, was.id));
  const chat = row ?? was;
  const change = useChatChange(epicId, chat);
  const offered = useOfferedPlaces({ epicId, chat, hostId });
  const isOff = useComputerIsOff(hostId);
  const wayTo = useRoleChangeWay();
  const { id, chatKind } = chat;
  if (
    !isOpen ||
    row === null ||
    change?.kind !== "refused" ||
    change.refusal !== refusal ||
    place === null ||
    chatKind === undefined ||
    offered === null ||
    !canTryAgain(refusal) ||
    !(isOff || offered.some((each) => each === place.kind))
  )
    return null;
  return () => {
    const chats = [{ id, kind: chatKind }];
    void changeChatRole({ epicId, hostId, chats, place }, wayTo(hostId));
  };
}

/** Stands among the app's notices for as long as it is mounted. */
function Shown(
  props: NoticeProps & {
    /** Why it was refused, `null` when no words are known for it. */
    readonly cause: string | null;
    readonly tryAgain: (() => void) | null;
  },
): ReactNode {
  const { notice, cause, tryAgain, onOver } = props;
  const id = useId();
  const over = useEffectEvent(onOver);
  const again = useEffectEvent(() => tryAgain?.());
  const [offer] = useState(() => createStore<boolean>()(() => false));
  const offersAgain = tryAgain !== null;
  useLayoutEffect(() => {
    offer.setState(offersAgain);
  }, [offer, offersAgain]);
  useEffect(() => {
    const show = notice.end.kind === "done" ? toast.success : toast.warning;
    show(<NoticeBody notice={notice} cause={cause} onOver={() => over()} />, {
      id,
      // The body counts the time itself.
      duration: Infinity,
      onDismiss: () => over(),
      action: <TryAgain offer={offer} onPress={() => again()} />,
    });
  }, [id, notice, cause, offer]);
  useEffect(
    () => () => {
      toast.dismiss(id);
    },
    [id],
  );
  return null;
}

/**
 * Asks for itself whether it is offered: the toaster draws a changed notice only
 * on a later timer, and a press before that would send nothing.
 */
function TryAgain(props: {
  readonly offer: StoreApi<boolean>;
  readonly onPress: () => void;
}): ReactNode {
  const isOffered = useStore(props.offer);
  return isOffered ? (
    <button type="button" data-button onClick={props.onPress}>
      Try again
    </button>
  ) : null;
}

/** Drawn among the app's notices, so outside the task. */
function NoticeBody(
  props: NoticeProps & { readonly cause: string | null },
): ReactNode {
  const { notice, cause, onOver } = props;
  const { chat, end } = notice;
  const body = useRef<HTMLDivElement>(null);
  const over = useEffectEvent(onOver);
  useEffect(() => {
    let leftMs = SHOWN_FOR_MS;
    // By the clock, a hidden page's rare ticks would count the time it was hidden.
    const timer = window.setInterval(() => {
      const isHeld = body.current
        ?.closest("[data-sonner-toast]")
        ?.matches(":hover, :focus-within");
      if (document.hidden || isHeld === true) return;
      leftMs -= TICK_MS;
      if (leftMs <= 0) over();
    }, TICK_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [notice]);
  return (
    <div ref={body} className="@container">
      <EpicSessionContext value={notice.handle}>
        {end.kind === "done" ? (
          <Sentence done={end.done} chat={chat} />
        ) : (
          <RefusedSentence
            name={displayTitle(chat.title, chat.chatKind ?? "chat")}
            cause={cause}
          />
        )}
      </EpicSessionContext>
    </div>
  );
}

/** Only the name in it is cut. */
function RefusedSentence(props: {
  readonly name: string;
  readonly cause: string | null;
}): ReactNode {
  const { name, cause } = props;
  return (
    <p>
      {"Couldn't change "}
      <span className="whitespace-nowrap">
        <TruncatedTextWithTooltip
          text={name}
          className="inline-block max-w-[calc(100%-1ch)] truncate align-bottom"
        />
        {cause === null ? "." : ":"}
      </span>
      {cause === null ? null : ` ${cause}.`}
    </p>
  );
}
