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
const CONNECTOR_WORDS: Words = {
  heading: "Ask in Slack. Get a pull request.",
  text: "A teammate mentions your bot. It does the work and posts the result in the thread. It’s the same bot you use in Traycer, and it works in GitHub, Linear and more.",
};
const FACTORY_TEXT =
  "Give a bot one job and what starts it: a new pull request, a Sentry issue or a webhook. It can follow your team’s shared skills, and stays within the permissions you set.";
const ENVIRONMENT_WORDS: FloorWords = {
  heading: "Set up once. Use everywhere.",
  text: "Your agent accounts, connectors and skills live in Personal, which is yours alone. Every computer in it shares them.",
  start:
    "On the computer you want to add, open Settings › Getting started and press “Move to Personal”.",
};
const SANDBOX_WORDS: FloorWords = {
  heading: "Send the heavy work to the cloud.",
  text: "That’s Cloud Burst. Your bot stays on your laptop and runs big builds and tests in a sandbox, a computer in the cloud. Or run the whole bot there and close the laptop.",
  start:
    "Ask your bot to run the tests in a sandbox, or choose one as a new task’s computer.",
};
/** What the person asks for on the Sandboxes floor, and what comes back. */
export const SANDBOX_REQUEST = "Run every test before we ship.";
export const SANDBOX_REPLY = "All passed. Your laptop stayed free.";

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
    before: "An agent read Slack only when you asked it in Traycer.",
    upgraded: {
      ...CONNECTOR_WORDS,
      start:
        "In Settings, pick Personal, connect Slack under Connectors, then add it to a bot. Your MCP servers keep working.",
    },
    fresh: {
      ...CONNECTOR_WORDS,
      start:
        "In Settings, pick Personal, connect Slack under Connectors, then add it to a bot.",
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
    before: "Big builds and tests tied up your computer.",
    upgraded: SANDBOX_WORDS,
    fresh: SANDBOX_WORDS,
  },
};

/** The Sandboxes floor while the server offers none. */
export const SANDBOXES_CLOSED: FloorWords = {
  ...SANDBOX_WORDS,
  start:
    "New sandboxes aren’t available right now. When they are, ask your bot to run the tests in one.",
};

export const INTRO: Readonly<Record<WhatsNewOpening, Words>> = {
  "from-v1": {
    heading: "Traycer 2.0",
    text: "Your tasks, chats and history came with you. Turn on the lights to see what changed.",
  },
  new: {
    heading: "Hello from Traycer",
    text: "Bots live here: AI teammates that build, fix and review your code, on your computer or in the cloud. See what they can do.",
  },
};

/** The first screen for somebody new who sets this computer up first. */
export const COMING_IN: Words = {
  heading: "Hello from Traycer",
  text: "Bots live here: AI teammates that build, fix and review your code, on your computer or in the cloud. Set yours up, then see what they can do.",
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
