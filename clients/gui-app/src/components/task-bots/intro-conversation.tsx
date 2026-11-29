import type { ReactNode } from "react";
import { CourierBotBubble } from "@/components/courier/courier-cards";
import { OptionKey } from "@/components/courier/courier-pending-cards";
import {
  courierClockLabel,
  courierDayLabel,
} from "@/components/courier/courier-time-label";
import { readFirstName } from "@/components/home/read-first-name";
import { Button } from "@/components/ui/button";
import { useSampledNow } from "@/lib/relative-time";
import { useAuthStore } from "@/stores/auth/auth-store";
import { BotMascot } from "./bot-mascot";
import { FactoryBadge } from "./factory-badge";
import { chooseIntroChoice, focusIntroComposer } from "./intro-choices";
import type { IntroDraft } from "./intro-drafts";
import {
  useNewBotConversationGreeting,
  type NewBotGreeting,
} from "./new-bot-conversation";

/** What the bot says first, and the question it asks with its choices. */
interface IntroScript {
  /** The greeting after "Hey <name>,". */
  readonly greeting: string;
  readonly question: string;
  readonly choices: readonly string[];
}

const NEW_TASK_SCRIPT: IntroScript = {
  greeting:
    "I'm new here and ready to take some work off your plate, so let's figure out where I can help most.",
  question: "What do you want done?",
  choices: [
    "Fix a bug",
    "Build a feature",
    "Review a pull request",
    "Explain this codebase",
  ],
};

const NEW_FACTORY_SCRIPT: IntroScript = {
  greeting:
    "a factory keeps doing one job for you and your team, without anyone starting it each time. Let's set up what this one does.",
  question: "What should this factory keep doing?",
  choices: [
    "Review every pull request",
    "Ship the weekly release",
    "Sort new bug reports",
    "Keep dependencies up to date",
  ],
};

const NEW_BOT_SCRIPT: IntroScript = {
  greeting:
    "I'm a new bot in this task. I can use its files, terminals and artifacts, but I haven't read its other chats.",
  question: "What should I take on?",
  choices: [
    "Review the latest changes",
    "Write the docs for this task",
    "Add tests for this task",
  ],
};

const SOMETHING_ELSE = "Something else";

/** The Start Page greeting of a new task or factory, above its composer. */
export function IntroDraftHero(props: {
  readonly intro: IntroDraft;
}): ReactNode {
  const factory = props.intro.kind === "factory";
  return (
    <div
      data-testid="intro-draft-hero"
      className="flex max-h-full min-h-0 w-full flex-col gap-4 overflow-y-auto text-start"
    >
      <span className="flex items-center gap-1.5 self-center rounded-full border border-border px-2.5 py-1 text-ui-sm font-medium text-foreground">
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
      />
    </div>
  );
}

/** A new top-level bot's greeting, in its empty chat. */
export function NewBotIntro(props: {
  readonly greeting: NewBotGreeting;
}): ReactNode {
  return (
    <div
      data-testid="new-bot-intro"
      className="flex h-full flex-col justify-end overflow-y-auto px-4 pb-4"
    >
      <div className="mx-auto w-full max-w-3xl">
        <IntroThread
          composerKey={props.greeting.composerKey}
          at={props.greeting.at}
          script={NEW_BOT_SCRIPT}
        />
      </div>
    </div>
  );
}

/** The greeting above the New Conversation composer, when a task's "new bot" opened it. */
export function NewBotConversationIntro(): ReactNode {
  const greeting = useNewBotConversationGreeting();
  if (greeting === null) return null;
  return (
    <div data-testid="new-bot-conversation-intro" className="w-full pb-2">
      <IntroThread
        composerKey={greeting.composerKey}
        at={greeting.at}
        script={NEW_BOT_SCRIPT}
      />
    </div>
  );
}

function IntroThread(props: {
  readonly composerKey: string;
  readonly at: number;
  readonly script: IntroScript;
}): ReactNode {
  const profile = useAuthStore((state) => state.profile);
  const name = profile === null ? null : readFirstName(profile.userName);
  const now = useSampledNow();
  const hello = name === null ? "Hey," : `Hey ${name},`;
  return (
    <div className="flex w-full flex-col items-start gap-2">
      <span className="self-center text-ui-xs text-muted-foreground tabular-nums">
        {`${courierDayLabel(props.at, now)} ${courierClockLabel(props.at)}`}
      </span>
      <CourierBotBubble focusable={false}>
        <p className="m-0 text-ui leading-7 text-foreground">
          {`${hello} ${props.script.greeting}`}
        </p>
      </CourierBotBubble>
      <IntroChoices
        composerKey={props.composerKey}
        question={props.script.question}
        choices={props.script.choices}
      />
    </div>
  );
}

/**
 * The question as a card of lettered choices. A choice is sent as the first
 * message; "Something else" puts the caret in the composer.
 */
function IntroChoices(props: {
  readonly composerKey: string;
  readonly question: string;
  readonly choices: readonly string[];
}): ReactNode {
  return (
    <div
      data-testid="intro-choices"
      className="flex w-full max-w-lg flex-col gap-2 rounded-xl border border-border bg-card p-3"
    >
      <h3 className="m-0 px-1 pb-1 text-ui-sm font-semibold text-foreground">
        {props.question}
      </h3>
      {props.choices.map((choice, index) => (
        <Button
          key={choice}
          type="button"
          variant="card-row"
          size="card-row"
          className="w-full"
          onClick={() => {
            chooseIntroChoice(props.composerKey, choice);
          }}
        >
          <OptionKey index={index} />
          <span className="whitespace-normal text-foreground">{choice}</span>
        </Button>
      ))}
      <Button
        type="button"
        variant="card-row"
        size="card-row"
        className="w-full"
        onClick={() => {
          focusIntroComposer(props.composerKey);
        }}
      >
        <OptionKey index={props.choices.length} />
        <span className="text-muted-foreground">{SOMETHING_ELSE}</span>
      </Button>
    </div>
  );
}
