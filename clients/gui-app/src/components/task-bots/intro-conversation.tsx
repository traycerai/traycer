import { use, useMemo, type ReactNode } from "react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { CourierBotBubble } from "@/components/courier/courier-cards";
import { CourierBotColumn } from "@/components/courier/courier-row-author";
import { useCourierPointerBubbles } from "@/components/courier/use-courier-touch-line";
import { useCourierThreadMarks } from "@/components/courier/courier-thread-context";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import { readFirstName } from "@/components/home/read-first-name";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { useSampledNow } from "@/lib/relative-time";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { cn } from "@/lib/utils";
import { useTimestampsShown } from "@/components/chat/use-timestamp-drawn";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { TranscriptOpening } from "@/lib/bots-in-tasks/bot-greeting-row";
import { useChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import { DrawnGreetingAtContext } from "./drawn-greeting-context";
import { INTRO_SCRIPTS, type IntroScript } from "./intro-scripts";

/**
 * Above chat `chatId`'s first message, the greeting this device opened it
 * with: its draft's bubble, without the choices. Drawn only for the task that
 * recorded it, and only over a transcript known to open with an ordinary row:
 * a chat that opens with a greeting row of its own shows that instead. Any
 * other chat keeps `children`' header.
 */
export function ChatGreetingHeader(props: {
  readonly enabled?: boolean;
  readonly taskId: string;
  readonly chatId: string;
  readonly opening: TranscriptOpening;
  readonly children: ReactNode;
}): ReactNode {
  const outer = use(ChatTimelineHeaderContext);
  const recorded = useChatGreeting(
    props.enabled !== false && props.opening === "other" ? props.chatId : null,
  );
  const greeting =
    recorded?.mode === "fixed" && recorded.taskId === props.taskId
      ? recorded
      : null;
  const script = greeting === null ? null : greeting.script;
  const at = greeting === null ? null : greeting.at;
  const header = useMemo(
    () =>
      script === null || at === null ? null : (
        <ChatGreetingIntro script={INTRO_SCRIPTS[script]} at={at} />
      ),
    [at, script],
  );
  return (
    <ChatTimelineHeaderContext value={header ?? outer}>
      <DrawnGreetingAtContext value={at}>
        {props.children}
      </DrawnGreetingAtContext>
    </ChatTimelineHeaderContext>
  );
}

/**
 * The kept greeting, under the day and time it was sent, as one of the bot's
 * bubbles. That line stands for the first message's day too, which opens no
 * separator of its own when it falls on the same day.
 *
 * Its column is a conversation row's (`CourierTimelineRow`): the reading
 * width caps the content box inside a 1rem gutter, so the bubble starts where
 * the bot's other bubbles start and takes the same share of the column.
 */
function ChatGreetingIntro(props: {
  readonly script: IntroScript;
  readonly at: number;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const now = useSampledNow();
  const timesShown = useTimestampsShown();
  return (
    <div
      data-testid="chat-greeting-intro"
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex flex-col items-start gap-4.5 pt-6 pb-4.5",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <span className="self-center text-ui-xs text-muted-foreground tabular-nums">
        {greetedAtLabel(props.at, now, timesShown)}
      </span>
      <ChatGreetingBubble script={props.script} />
    </div>
  );
}

/**
 * The greeting's bubble, which in a chat more than one person writes in sits
 * beside the bot's mascot, as the bot's first run of bubbles does. It has no
 * actions, but keeps the width cap the bot's bubbles keep, so it is never
 * wider than they are.
 */
function ChatGreetingBubble(props: {
  readonly script: IntroScript;
}): ReactNode {
  const group = useCourierThreadMarks()?.botFace === true;
  const pointerBubbles = useCourierPointerBubbles();
  const bubble = (
    <CourierBotBubble
      focusable={false}
      ref={null}
      pointerBubbles={pointerBubbles}
      fills={false}
    >
      <IntroGreetingText script={props.script} />
    </CourierBotBubble>
  );
  return <CourierBotColumn group={group}>{bubble}</CourierBotColumn>;
}

/**
 * The greeting's day, and its clock unless the Layout setting hides message
 * times, as the bubbles' times are.
 */
function greetedAtLabel(at: number, now: number, timesShown: boolean): string {
  const day = courierDayLabel(at, now);
  return timesShown ? `${day} ${courierClockLabel(at)}` : day;
}

function IntroGreetingText(props: { readonly script: IntroScript }): ReactNode {
  const profile = useAuthStore((state) => state.profile);
  const name = profile === null ? null : readFirstName(profile.userName);
  const hello = name === null ? "Hey," : `Hey ${name},`;
  return (
    <p className="m-0 text-ui leading-normal text-foreground">
      {`${hello} ${props.script.greeting}`}
    </p>
  );
}
