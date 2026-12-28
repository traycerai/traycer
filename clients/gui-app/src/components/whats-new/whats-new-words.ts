import {
  FLOOR,
  type FloorIndex,
  type SetupStep,
  type WhatsNewOpening,
} from "@/components/whats-new/building/scene";

export interface Words {
  readonly heading: string;
  readonly text: string;
}

export interface FloorWords extends Words {
  /** Where the person finds it in the app. */
  readonly start: string;
}

interface Floor {
  readonly label: string;
  /** How it went in version 1, said while the floor is dark. */
  readonly before: string;
  readonly upgraded: FloorWords;
  /** The same floor for somebody new, who is never told about version 1. */
  readonly fresh: FloorWords;
}

const CALL_WORDS: FloorWords = {
  heading: "Call your bot.",
  text: "Talk to it like a colleague. It answers out loud, with live captions, and you can still type.",
  start: "Press the phone in a bot’s message box.",
};
const FACTORY_TEXT =
  "A factory is a task with one job. Its bot can review every new pull request as it opens. A Sentry issue or a webhook can start it too.";
const ENVIRONMENT_WORDS: FloorWords = {
  heading: "Set up once. Use everywhere.",
  text: "Your agent accounts, connectors and skills live in Personal, which is yours alone. Every computer in it shares them.",
  start:
    "On the computer you want to add, open Settings, press Manage next to Environment, then “Move to Personal…”.",
};
const SANDBOX_TEXT =
  "A sandbox is a computer in the cloud. It keeps working while your laptop is shut, sleeps when idle, and wakes when you message its bot.";
/** What the bot answers once the person's message woke its sandbox. */
export const SANDBOX_REPLY = "Passed. You can retry without reloading.";

export const FLOORS: Readonly<Record<FloorIndex, Floor>> = {
  [FLOOR.bots]: {
    label: "Bots",
    before: "Agents could start agents, and you found them all in one list.",
    upgraded: {
      heading: "Your chats are bots now.",
      text: "The same agent and history, now with a face. When your bot starts other agents, they appear under it as workers. Ask a side question in a thread, and the work goes on.",
      start: "Your bots are already here. Open any task.",
    },
    fresh: {
      heading: "Give a bot a task.",
      text: "It runs on an agent like Claude Code or Codex, on your account, and can bring in other agents as workers. Ask a side question in a thread, and the work goes on.",
      start: "Pick a folder or a repository, then write the task.",
    },
  },
  [FLOOR.calls]: {
    label: "Calls",
    before: "You could speak a message, but the answer came as text.",
    upgraded: CALL_WORDS,
    fresh: CALL_WORDS,
  },
  [FLOOR.connectors]: {
    label: "Connectors",
    before: "An agent read your team chat only when you asked it in Traycer.",
    upgraded: {
      heading: "Now your bot answers in your team chat.",
      text: "Teammates mention it and it answers there. It works in GitHub, GitLab and more.",
      start:
        "Connect Discord or Teams in Settings › Connectors, then add it to a bot. Your MCP servers keep working.",
    },
    fresh: {
      heading: "Mention your bot in your team chat.",
      text: "It answers right there, from the computer you choose. You decide who can message it. It works in GitHub, GitLab and more.",
      start:
        "Connect Discord or Teams in Settings › Connectors, then add it to a bot.",
    },
  },
  [FLOOR.factories]: {
    label: "Factories",
    before: "You or your own script started every task.",
    upgraded: {
      heading: "Now tasks start themselves.",
      text: FACTORY_TEXT,
      start: "Open a new task and press “Start a factory”.",
    },
    fresh: {
      heading: "Some tasks start themselves.",
      text: FACTORY_TEXT,
      start: "Open a new task and press “Start a factory”.",
    },
  },
  [FLOOR.environments]: {
    label: "Environments",
    before:
      "You set up accounts, MCP servers and skills on every computer, one by one.",
    upgraded: {
      ...ENVIRONMENT_WORDS,
      text: "Personal is yours alone. Its computers share accounts, connectors and skills. Each computer keeps its own setup until you move it.",
    },
    fresh: ENVIRONMENT_WORDS,
  },
  [FLOOR.sandboxes]: {
    label: "Sandboxes",
    before: "One of your computers had to stay on.",
    upgraded: {
      heading: "Now you can close the laptop.",
      text: SANDBOX_TEXT,
      start:
        "When you start a task, choose a sandbox as its computer. Running tasks stay where they are.",
    },
    fresh: {
      heading: "Close the laptop.",
      text: SANDBOX_TEXT,
      start:
        "When you start a task, choose a sandbox as its computer. Your accounts and settings are on it.",
    },
  },
};

/** The Sandboxes floor while the server offers none. */
export const SANDBOXES_CLOSED: FloorWords = {
  heading: "Close the laptop.",
  text: SANDBOX_TEXT,
  start:
    "New sandboxes aren’t available right now. When they are, choose one as a new task’s computer.",
};

export const INTRO: Readonly<Record<WhatsNewOpening, Words>> = {
  "from-v1": {
    heading: "Traycer 2.0",
    text: "Your tasks, chats and history came with you. Turn on the lights to see what changed on each floor.",
  },
  new: {
    heading: "Hello from Traycer",
    text: "Bots live here: AI teammates that build, fix and review your code, on your computer or in the cloud. Ride up to see what they do.",
  },
};

/** The first screen for somebody new who sets this computer up first. */
export const COMING_IN: Words = {
  heading: "Hello from Traycer",
  text: "Bots live here: AI teammates that build, fix and review your code, on your computer or in the cloud. Set yours up, then ride up to see what they do.",
};

interface SetupWords extends Words {
  readonly label: string;
}

/** The setup, on the ground floor. */
export const SETUP: Readonly<Record<SetupStep, SetupWords>> = {
  agents: {
    label: "Your agents",
    heading: "Choose who works here.",
    text: "Every bot runs on an agent you already use, like Claude Code or Codex, with your own account. Turn on the ones you want.",
  },
  work: {
    label: "Your work",
    heading: "Bring your work along.",
    text: "These are your earlier sessions with your agents. Import the ones you want to continue here.",
  },
};

/** The last screen for somebody whose bots are there already. */
export const END: Words = {
  heading: "Your bots are waiting.",
  text: "The same chats, right where you left them. To see this again, open Settings › Getting started.",
};

/** The last screen for somebody who makes a bot. */
export const MAKING: Words = {
  heading: "Now make one yours.",
  text: "You can have a bot for each kind of work. Pick a look for this one. Its first task names it, and you can rename it.",
};
