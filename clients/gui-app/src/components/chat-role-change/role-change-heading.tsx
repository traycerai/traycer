import type { ReactNode } from "react";
import { useComputerName } from "@/components/chat-role-change/use-computer-name";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { chatRow } from "@/components/task-bots/chat-rows";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { useEpicStore } from "@/hooks/use-epic-store";
import { undoRoleChange } from "@/lib/chat-role-change/change-chat-role";
import {
  canTryAgain,
  refusalWords,
} from "@/lib/chat-role-change/refusal-words";
import {
  useAnyIsChanging,
  useDoneChange,
  type DoneChange,
} from "@/lib/chat-role-change/role-change-store";
import { useSupportedChanges } from "@/lib/chat-role-change/supported-changes";
import { useRoleChangeWay } from "@/lib/chat-role-change/use-role-change-way";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** The last change of the task that is done, and its Undo. */
export function RoleChangeHeading(props: {
  readonly epicId: string;
}): ReactNode {
  const done = useDoneChange(props.epicId);
  const chat = useEpicStore((state) =>
    done === null ? null : chatRow(state.chats.byId, done.chatIds[0]),
  );
  return done === null || chat === null ? null : (
    <Done epicId={props.epicId} done={done} chat={chat} />
  );
}

function Done(props: {
  readonly epicId: string;
  readonly done: DoneChange;
  readonly chat: ChatProjection;
}): ReactNode {
  const { epicId, done, chat } = props;
  const { hostId, undo, undoRefused } = done;
  const computer = useComputerName(hostId);
  const isChanging = useAnyIsChanging(epicId, done.chatIds);
  const isOver = useDeadlineReached(undo?.until ?? null);
  const supported = useSupportedChanges(epicId, hostId);
  const wayTo = useRoleChangeWay();
  const canUndo =
    undo !== null && !isOver && !isChanging && supported?.undo === true;
  const undoButton = (label: string): ReactNode => (
    <Button
      type="button"
      variant="underlined"
      size="inline"
      onClick={() => {
        void undoRoleChange(epicId, done, wayTo(hostId));
      }}
    >
      {label}
    </Button>
  );
  if (undoRefused !== null)
    return (
      <Line>
        <span>{refusalWords(undoRefused, { computer, chat })}.</span>
        {canUndo && canTryAgain(undoRefused) ? undoButton("Try again") : null}
      </Line>
    );
  return (
    <Line>
      <Sentence done={done} chat={chat} />
      {isChanging ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="typing"
        />
      ) : null}
      {canUndo ? undoButton("Undo") : null}
    </Line>
  );
}

function Line(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="flex min-w-0 items-center gap-2.5">{props.children}</div>
  );
}

/** Only the names in it are cut. With little room it takes more lines first. */
function Sentence(props: {
  readonly done: DoneChange;
  readonly chat: ChatProjection;
}): ReactNode {
  const { place } = props.done;
  const botId = place.kind === "bot" ? null : place.botChatId;
  const bot = useEpicStore((state) =>
    botId === null ? null : chatRow(state.chats.byId, botId),
  );
  return (
    <p className="flex min-w-0 gap-x-1 @max-2xl:flex-wrap">
      <TruncatedTextWithTooltip
        text={displayTitle(props.chat.title, place.kind)}
        className="truncate"
      />
      {place.kind === "bot" ? (
        <span className="shrink-0"> is a bot now</span>
      ) : (
        <>
          <span className="shrink-0"> works for </span>
          <TruncatedTextWithTooltip
            text={displayTitle(bot?.title ?? "", "bot")}
            className="truncate"
          />
          <span className="shrink-0"> now</span>
        </>
      )}
    </p>
  );
}
