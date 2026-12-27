import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { Sentence } from "@/components/chat-role-change/role-change-heading";
import { RoleChangeQuestions } from "@/components/chat-role-change/role-change-questions";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import { useOfferedPlaces } from "@/components/chat-role-change/use-offered-places";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  changeChatRole,
  takeRoleChangeQuestions,
} from "@/lib/chat-role-change/change-chat-role";
import { canTryAgain, causeWords } from "@/lib/chat-role-change/refusal-words";
import {
  noticeAfter,
  noticeOf,
  tasksBeingChanged,
  type RoleChangeNotice,
} from "@/lib/chat-role-change/role-change-notice";
import {
  useRoleChangeStore,
  type RefusedChange,
} from "@/lib/chat-role-change/role-change-store";
import { useIsRoleChangeWindowOpen } from "@/lib/chat-role-change/role-change-windows";
import { useComputerIsOff } from "@/lib/chat-role-change/supported-changes";
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";
import { displayTitle } from "@/lib/display-title";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const SHOWN_FOR_MS = 10_000;
const TICK_MS = 200;

/**
 * Says how a change of a chat went, and asks what it needs an answer to,
 * wherever the person has gone since. A window that shows the changes of a task
 * does both itself.
 */
export function RoleChangeNotices(): ReactNode {
  const personId = useCloudChatViewerId();
  return <NoticesOf key={personId} personId={personId} />;
}

function NoticesOf(props: { readonly personId: string }): ReactNode {
  const { personId } = props;
  const [shown, setShown] = useState<RoleChangeNotice | null>(null);
  const tasks = useRoleChangeStore(
    useShallow((state) => tasksBeingChanged(state, personId)),
  );
  useEffect(
    () =>
      useRoleChangeStore.subscribe((now, before) => {
        const came = noticeOf(now, before, personId);
        setShown((notice) => noticeAfter(notice, came, now, personId));
      }),
    [personId],
  );
  return (
    <>
      {tasks.map((epicId) => (
        <QuestionsOfTask key={epicId} epicId={epicId} />
      ))}
      {shown === null ? null : (
        <EpicSessionContext value={shown.handle}>
          <Notice
            key={`${shown.end.kind}:${String(shown.order)}:${shown.chat.id}`}
            notice={shown}
            onOver={() => {
              setShown((notice) => (notice === shown ? null : notice));
            }}
          />
        </EpicSessionContext>
      )}
    </>
  );
}

function QuestionsOfTask(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  const registry = getOpenEpicRegistry();
  const handle = useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.peek(epicId),
  );
  return handle === null ? null : (
    <EpicSessionContext value={handle}>
      <OwnQuestions epicId={epicId} />
    </EpicSessionContext>
  );
}

/** Keeps a question of a window that closes, and then asks it. */
function OwnQuestions(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  useEffect(() => takeRoleChangeQuestions(epicId), [epicId]);
  return useIsRoleChangeWindowOpen(epicId) ? null : (
    <RoleChangeQuestions epicId={epicId} />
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
  const { epicId, chat } = notice;
  const { refusal } = change;
  const computer = useComputerName(refusal.hostId);
  const tryAgain = useTryAgain(epicId, chat, change);
  return (
    <>
      <AskWhatCanChange epicId={epicId} hostIds={[refusal.hostId]} />
      <Shown
        notice={notice}
        cause={causeWords(refusal, { computer, chat })}
        tryAgain={tryAgain}
        onOver={onOver}
      />
    </>
  );
}

/** Makes the refused press again, `null` where that cannot end otherwise. */
function useTryAgain(
  epicId: string,
  was: ChatProjection,
  { refusal, place }: RefusedChange,
): (() => void) | null {
  const { hostId } = refusal;
  const chat =
    useEpicStore((state) => chatRow(state.chats.byId, was.id)) ?? was;
  const offered = useOfferedPlaces({ epicId, chat, hostId });
  const isOff = useComputerIsOff(hostId);
  const wayTo = useRoleChangeWay();
  const { id, chatKind } = chat;
  if (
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
  const offersAgain = tryAgain !== null;
  useEffect(() => {
    const show = notice.end.kind === "done" ? toast.success : toast.warning;
    show(<NoticeBody notice={notice} cause={cause} onOver={() => over()} />, {
      id,
      // The body counts the time itself.
      duration: Infinity,
      onDismiss: () => over(),
      action: offersAgain
        ? { label: "Try again", onClick: () => again() }
        : undefined,
    });
  }, [id, notice, cause, offersAgain]);
  useEffect(
    () => () => {
      toast.dismiss(id);
    },
    [id],
  );
  return null;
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
    let last = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const passed = now - last;
      last = now;
      const isHeld = body.current
        ?.closest("[data-sonner-toast]")
        ?.matches(":hover, :focus-within");
      if (document.hidden || isHeld === true) return;
      leftMs -= passed;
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
