import type { ChatGreetingScript } from "@/stores/task-bots/chat-greeting-store";

/** A first job the bot offers, and the names picking it gives. */
export interface IntroChoice {
  readonly label: string;
  /** The name the bot takes. */
  readonly bot: string;
  /** The name its new task or factory takes; `null` for a bot added to a task. */
  readonly task: string | null;
}

/** What the bot says first, and the question it asks with its choices. */
export interface IntroScript {
  /** The greeting after "Hey <name>,". */
  readonly greeting: string;
  readonly question: string;
  readonly choices: readonly IntroChoice[];
}

export const NEW_TASK_SCRIPT: IntroScript = {
  greeting:
    "I'm new here and ready to take some work off your plate, so let's figure out where I can help most.",
  question: "What do you want done?",
  choices: [
    { label: "Fix a bug", bot: "Bugfix", task: "Fix a bug" },
    { label: "Build a feature", bot: "Feature", task: "Build a feature" },
    {
      label: "Review a pull request",
      bot: "Review",
      task: "Review a pull request",
    },
    {
      label: "Explain this codebase",
      bot: "Guide",
      task: "Explain this codebase",
    },
  ],
};

export const NEW_FACTORY_SCRIPT: IntroScript = {
  greeting:
    "a factory keeps doing one job for you and your team, without anyone starting it each time. Let's set up what this one does.",
  question: "What should this factory keep doing?",
  choices: [
    {
      label: "Review every pull request",
      bot: "Reviews",
      task: "Pull request Factory",
    },
    {
      label: "Ship the weekly release",
      bot: "Release",
      task: "Weekly release Factory",
    },
    {
      label: "Sort new bug reports",
      bot: "Triage",
      task: "Bug report Factory",
    },
    {
      label: "Keep dependencies up to date",
      bot: "Updates",
      task: "Dependency Factory",
    },
  ],
};

export const NEW_BOT_SCRIPT: IntroScript = {
  greeting:
    "I'm a new bot in this task. I can use its files, terminals and artifacts, but I haven't read its other chats.",
  question: "What should I take on?",
  choices: [
    { label: "Review the latest changes", bot: "Review", task: null },
    { label: "Write the docs for this task", bot: "Docs", task: null },
    { label: "Add tests for this task", bot: "Tests", task: null },
  ],
};

export const INTRO_SCRIPTS: Readonly<Record<ChatGreetingScript, IntroScript>> =
  {
    task: NEW_TASK_SCRIPT,
    factory: NEW_FACTORY_SCRIPT,
    bot: NEW_BOT_SCRIPT,
  };

/**
 * The choice of `script` that a first message of `text` is, or `null` for
 * words of the person's own: those are left to the generated titles.
 */
export function introChoiceSent(
  script: ChatGreetingScript,
  text: string,
): IntroChoice | null {
  const sent = text.trim();
  return (
    INTRO_SCRIPTS[script].choices.find((choice) => choice.label === sent) ??
    null
  );
}
