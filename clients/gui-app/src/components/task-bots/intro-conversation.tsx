import { use, useEffect, useMemo, useRef, type ReactNode } from "react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import {
  COURIER_BOT_OUTLINE,
  CourierBotBubble,
} from "@/components/courier/courier-cards";
import { OptionKey } from "@/components/courier/courier-pending-cards";
import { CourierBotColumn } from "@/components/courier/courier-row-author";
import { useCourierThreadMarks } from "@/components/courier/courier-thread-context";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import { readFirstName } from "@/components/home/read-first-name";
import { Button } from "@/components/ui/button";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { useTimestampsShown } from "@/components/chat/use-timestamp-drawn";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  markChatGreetingFixed,
  useChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";
import { BotMascot } from "./bot-mascot";
import { chatRow } from "./chat-rows";
import { FactoryBadge } from "./factory-badge";
import {
  chooseIntroChoice,
  chooseIntroChoiceOnceNamed,
  chooseSomethingElse,
  useIntroGreetingShown,
  useSomethingElseChosen,
} from "./intro-choices";
import type { IntroDraft } from "./intro-drafts";
import {
  INTRO_SCRIPTS,
  NEW_BOT_SCRIPT,
  NEW_FACTORY_SCRIPT,
  NEW_TASK_SCRIPT,
  type IntroChoice,
  type IntroScript,
} from "./intro-scripts";
import { useNameNewBot, type NewBotGreeting } from "./new-bot-conversation";

const SOMETHING_ELSE = "Something else";

/** A new task's or factory's greeting, above its draft's composer. */
export function IntroDraftHero(props: {
  readonly intro: Pick<IntroDraft, "draftId" | "kind" | "openedAt">;
}): ReactNode {
  const factory = props.intro.kind === "factory";
  return (
    <div
      data-testid="intro-draft-hero"
      className="flex max-h-full min-h-0 w-full flex-col gap-6 overflow-y-auto text-start"
    >
      <span
        className={cn(
          "flex items-center gap-2 self-center rounded-full py-1.5 pr-3.5 pl-2.5 text-ui font-medium text-foreground",
          COURIER_BOT_OUTLINE,
        )}
      >
        {factory ? (
          <FactoryBadge color={null} className={undefined} />
        ) : (
          <BotMascot chatId={props.intro.draftId} appearance={null} />
        )}
        {factory ? "New factory" : "New bot"}
      </span>
      <IntroThread
        composerKey={props.intro.draftId}
        at={props.intro.openedAt}
        script={factory ? NEW_FACTORY_SCRIPT : NEW_TASK_SCRIPT}
        choose={(choice) => {
          chooseIntroChoice(props.intro.draftId, choice.label);
        }}
      />
    </div>
  );
}

/** A new top-level bot's empty chat: its fixed greeting, or its mascot while it greets. */
export function NewBotGreetingView(props: {
  readonly greeting: NewBotGreeting;
}): ReactNode {
  return props.greeting.kind === "waiting" ? (
    <NewBotWaiting chatId={props.greeting.composerKey} />
  ) : (
    <NewBotIntro greeting={props.greeting} />
  );
}

/**
 * A new bot greeting the person with a turn of its own, before its first
 * message: only its mascot. The line above the message box says it is working.
 */
function NewBotWaiting(props: { readonly chatId: string }): ReactNode {
  // Drawn only for a bot of an open task (`useNewBotGreeting`), so its store
  // is there.
  const appearance = useEpicStore(
    (state) => chatRow(state.chats.byId, props.chatId)?.appearance ?? null,
  );
  return (
    <div
      data-testid="new-bot-waiting"
      className="my-auto flex h-full w-full flex-col items-center justify-center px-4 pb-15"
    >
      <BotMascot chatId={props.chatId} appearance={appearance} size="lg" />
    </div>
  );
}

/**
 * A new top-level bot's greeting, in its empty chat: at the top of the tile,
 * in the column its message box takes.
 */
function NewBotIntro(props: { readonly greeting: NewBotGreeting }): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const { composerKey, liveGreetingFailed } = props.greeting;
  // In place of a live greeting that reached the person with nothing: from
  // now on this chat greets with the fixed greeting, above its first message
  // too.
  useEffect(() => {
    if (liveGreetingFailed) markChatGreetingFixed(composerKey);
  }, [composerKey, liveGreetingFailed]);
  const nameBot = useNameNewBot(composerKey);
  const naming = useRef(false);
  // The choice goes in the box at once and is sent once the bot is named
  // after it, so the host does not title the bot from the message.
  const choose = (choice: IntroChoice): void => {
    if (naming.current) return;
    naming.current = true;
    void chooseIntroChoiceOnceNamed(
      composerKey,
      choice.label,
      nameBot(choice),
    ).then(() => {
      naming.current = false;
    });
  };
  return (
    <div
      data-testid="new-bot-intro"
      className="flex h-full flex-col overflow-y-auto px-4 pt-6 pb-4"
    >
      <div
        className={cn("mx-auto w-full", readingWidth.className)}
        style={{ maxWidth: readingWidth.maxWidth }}
      >
        <IntroThread
          composerKey={composerKey}
          at={props.greeting.at}
          script={NEW_BOT_SCRIPT}
          choose={choose}
        />
      </div>
    </div>
  );
}

/**
 * Above chat `chatId`'s first message, the greeting this device opened it
 * with: its draft's bubble, without the choices. A chat that was not greeted
 * here, or has nothing in it yet, keeps `children`' header.
 */
export function ChatGreetingHeader(props: {
  readonly chatId: string;
  readonly hasMessages: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const outer = use(ChatTimelineHeaderContext);
  const recorded = useChatGreeting(props.chatId);
  // A live greeting is the bot's own first message; only the fixed one is
  // drawn above the conversation.
  const greeting = recorded?.mode === "fixed" ? recorded : null;
  const script = greeting === null ? null : greeting.script;
  const at = greeting === null ? null : greeting.at;
  const header = useMemo(
    () =>
      script === null || at === null || !props.hasMessages ? null : (
        <ChatGreetingIntro script={INTRO_SCRIPTS[script]} at={at} />
      ),
    [at, props.hasMessages, script],
  );
  return (
    <ChatTimelineHeaderContext value={header ?? outer}>
      {props.children}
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
        "mx-auto box-content flex w-[calc(100%-2rem)] flex-col items-start gap-4.5 px-4 pt-6 pb-4.5",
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
 * beside the bot's mascot, as the bot's first run of bubbles does.
 */
function ChatGreetingBubble(props: {
  readonly script: IntroScript;
}): ReactNode {
  const group = useCourierThreadMarks()?.group === true;
  const bubble = (
    <CourierBotBubble focusable={false}>
      <IntroGreetingText script={props.script} />
    </CourierBotBubble>
  );
  return <CourierBotColumn group={group}>{bubble}</CourierBotColumn>;
}

function IntroThread(props: {
  readonly composerKey: string;
  readonly at: number;
  readonly script: IntroScript;
  readonly choose: (choice: IntroChoice) => void;
}): ReactNode {
  return (
    <div className="flex w-full flex-col items-start gap-4.5">
      <IntroGreeting at={props.at} script={props.script} />
      <IntroChoices
        composerKey={props.composerKey}
        question={props.script.question}
        choices={props.script.choices}
        choose={props.choose}
      />
    </div>
  );
}

/** When the bot greeted, and its greeting bubble: items of the caller's column. */
function IntroGreeting(props: {
  readonly at: number;
  readonly script: IntroScript;
}): ReactNode {
  const now = useSampledNow();
  const timesShown = useTimestampsShown();
  return (
    <>
      <span className="self-center text-ui-xs text-muted-foreground tabular-nums">
        {greetedAtLabel(props.at, now, timesShown)}
      </span>
      <IntroBubble script={props.script} />
    </>
  );
}

/**
 * The greeting's day, and its clock unless the Layout setting hides message
 * times, as the bubbles' times are.
 */
function greetedAtLabel(at: number, now: number, timesShown: boolean): string {
  const day = courierDayLabel(at, now);
  return timesShown ? `${day} ${courierClockLabel(at)}` : day;
}

function IntroBubble(props: { readonly script: IntroScript }): ReactNode {
  return (
    // The bot's bubble, as wide as the column the choices and the message box
    // share rather than a reply's share of it.
    <div
      className={cn(
        "w-fit min-w-0 max-w-full rounded-4xl px-4 py-3 [overflow-wrap:anywhere]",
        COURIER_BOT_OUTLINE,
      )}
    >
      <IntroGreetingText script={props.script} />
    </div>
  );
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

/**
 * The question as one card of flat, lettered rows. A choice is sent as the
 * first message; "Something else" stays chosen and puts the caret in the
 * composer, which then asks the person to describe the work.
 */
function IntroChoices(props: {
  readonly composerKey: string;
  readonly question: string;
  readonly choices: readonly IntroChoice[];
  /** Sends `choice` as the first message. */
  readonly choose: (choice: IntroChoice) => void;
}): ReactNode {
  const { composerKey } = props;
  const somethingElse = useSomethingElseChosen(composerKey);
  useIntroGreetingShown(composerKey);
  return (
    <div
      data-testid="intro-choices"
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-4xl px-3 pt-4 pb-2.5",
        COURIER_BOT_OUTLINE,
      )}
    >
      <h3 className="m-0 px-1.5 pb-2 text-ui font-semibold text-foreground">
        {props.question}
      </h3>
      {props.choices.map((choice, index) => (
        <Button
          key={choice.label}
          type="button"
          variant="ghost"
          size="option-row"
          className="w-full"
          onClick={() => {
            props.choose(choice);
          }}
        >
          <OptionKey index={index} />
          <span className="whitespace-normal text-foreground">
            {choice.label}
          </span>
        </Button>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="option-row"
        className="w-full"
        aria-pressed={somethingElse}
        onClick={() => {
          chooseSomethingElse(composerKey);
        }}
      >
        <OptionKey index={props.choices.length} />
        <span className="text-muted-foreground">{SOMETHING_ELSE}</span>
      </Button>
    </div>
  );
}
