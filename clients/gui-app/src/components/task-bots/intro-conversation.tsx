import { use, useMemo, useRef, type ReactNode } from "react";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
import { CourierBubbleLine } from "@/components/courier/courier-bubble-actions";
import { COURIER_BOT_FILL } from "@/components/courier/courier-cards";
import { OptionKey } from "@/components/courier/courier-pending-cards";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import { readFirstName } from "@/components/home/read-first-name";
import { Button } from "@/components/ui/button";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import { BotMascot } from "./bot-mascot";
import { FactoryBadge } from "./factory-badge";
import {
  chooseIntroChoice,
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

/** The Start Page greeting of a new task or factory, above its composer. */
export function IntroDraftHero(props: {
  readonly intro: IntroDraft;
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
          COURIER_BOT_FILL,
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

/** How long a chosen first message waits for its bot's name before it is sent without it. */
const NAMING_WAIT_MS = 5_000;

/** Resolves once `named` settles, or after `NAMING_WAIT_MS` should it not. */
function namedOrTimedOut(named: Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, NAMING_WAIT_MS);
    void named.finally(() => {
      window.clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * A new top-level bot's greeting, in its empty chat: at the top of the tile,
 * in the column its message box takes.
 */
export function NewBotIntro(props: {
  readonly greeting: NewBotGreeting;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const { composerKey } = props.greeting;
  const nameBot = useNameNewBot(composerKey);
  const naming = useRef(false);
  // The bot is named after the choice before the choice is sent, so the host
  // does not title it from the message. A name that does not arrive holds the
  // message back only so long: the name is the bot's, the message the person's.
  const choose = (choice: IntroChoice): void => {
    if (naming.current) return;
    naming.current = true;
    void namedOrTimedOut(nameBot(choice)).then(() => {
      naming.current = false;
      chooseIntroChoice(composerKey, choice.label);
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
  const greeting = useChatGreeting(props.chatId);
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
 * The kept greeting, in the column the transcript's messages take, with its
 * day and time in the line under it as a message carries its time: the first
 * message's day separator below it starts the conversation proper.
 */
function ChatGreetingIntro(props: {
  readonly script: IntroScript;
  readonly at: number;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const now = useSampledNow();
  return (
    <div
      data-testid="chat-greeting-intro"
      className={cn(
        "mx-auto flex w-full flex-col items-start px-6 pt-6 pb-2",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <IntroBubble script={props.script} />
      <CourierBubbleLine
        side="bot"
        time={{ label: greetedAtLabel(props.at, now), shown: true }}
        actions={null}
        actionsShown={false}
      />
    </div>
  );
}

function IntroThread(props: {
  readonly composerKey: string;
  readonly at: number;
  readonly script: IntroScript;
  readonly choose: (choice: IntroChoice) => void;
}): ReactNode {
  return (
    <div className="flex w-full flex-col items-start gap-3">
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
  return (
    <>
      <span className="self-center pb-2 text-ui-xs text-muted-foreground tabular-nums">
        {greetedAtLabel(props.at, now)}
      </span>
      <IntroBubble script={props.script} />
    </>
  );
}

function greetedAtLabel(at: number, now: number): string {
  return `${courierDayLabel(at, now)} ${courierClockLabel(at)}`;
}

function IntroBubble(props: { readonly script: IntroScript }): ReactNode {
  const profile = useAuthStore((state) => state.profile);
  const name = profile === null ? null : readFirstName(profile.userName);
  const hello = name === null ? "Hey," : `Hey ${name},`;
  return (
    // The bot's bubble, as wide as the column the choices and the message box
    // share rather than a reply's share of it.
    <div
      className={cn(
        "w-fit min-w-0 max-w-full rounded-2xl px-3.75 py-2.5 [overflow-wrap:anywhere]",
        COURIER_BOT_FILL,
      )}
    >
      <p className="m-0 text-ui leading-7 text-foreground">
        {`${hello} ${props.script.greeting}`}
      </p>
    </div>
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
        "flex w-full flex-col gap-0.5 rounded-2xl px-3 pt-4 pb-2.5",
        COURIER_BOT_FILL,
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
