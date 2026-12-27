import type {
  FloorIndex,
  SetupStep,
  WhatsNewOpening,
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

const FACTORY_TEXT =
  "A factory repeats one kind of task for you. A new pull request, an error in Sentry or a webhook starts its bot.";
const SKILL_TEXT =
  "When a bot learns something, it suggests an edit. Accept it, and every bot works that way from then on.";
const ENVIRONMENT_TEXT =
  "Accounts, secrets, skills and connectors live in an environment, and every computer in it has them all. Yours is Personal, and a team has a separate one.";
const SANDBOX_TEXT =
  "A sandbox is a computer in the cloud. It keeps working while your laptop is shut, sleeps when idle, and wakes when you message its bot.";

export const FLOORS: Readonly<Record<FloorIndex, Floor>> = {
  0: {
    label: "Bots",
    before: "Agents could start agents, but each was just a line in a list.",
    upgraded: {
      heading: "Your chats are bots now.",
      text: "The same Claude Code or Codex, with the same history, and now a face. Agents it starts are its workers. Ask a side question in a thread, and the work goes on.",
      start: "Your bots are already here. Open any task.",
    },
    fresh: {
      heading: "Give a bot a task.",
      text: "A bot is Claude Code, Codex or another agent, on your account. It starts workers you can open and message, and shows you every change. Ask a side question in a thread, and the work goes on.",
      start: "Pick a folder or a repository, then write the task.",
    },
  },
  1: {
    label: "Connectors",
    before: "An agent read Slack only when you asked it in Traycer.",
    upgraded: {
      heading: "Now Slack can call your bot.",
      text: "Teammates mention it, and it answers right there. GitHub, Linear and others work too.",
      start:
        "Connect Slack in Settings › Connectors, then add it to a bot. Your MCP servers keep working.",
    },
    fresh: {
      heading: "Call your bot from Slack.",
      text: "Mention it by name, and it answers right there. It works on the computer you choose, and you decide who can message it. GitHub, Linear and others work too.",
      start: "Connect Slack in Settings › Connectors, then add it to a bot.",
    },
  },
  2: {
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
  3: {
    label: "Skills",
    before: "A skill stayed on one computer.",
    upgraded: {
      heading: "Now bots improve your skills.",
      text: SKILL_TEXT,
      start:
        "Yours still work here, in Settings › Skills. Move this computer to Personal to have them on your others too.",
    },
    fresh: {
      heading: "Teach every bot at once.",
      text: `A skill tells your bots how you work. ${SKILL_TEXT}`,
      start: "Write your first one in Settings › Skills.",
    },
  },
  4: {
    label: "Environments",
    before: "You set up each computer by itself.",
    upgraded: {
      heading: "Now you set up once.",
      text: ENVIRONMENT_TEXT,
      start:
        "This computer keeps its own setup until you press “Move to Personal…” in Settings › Environments.",
    },
    fresh: {
      heading: "Set up once.",
      text: ENVIRONMENT_TEXT,
      start: "Find it in Settings › Environments.",
    },
  },
  5: {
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

export const FLOORS_UP: Readonly<
  Record<WhatsNewOpening, readonly FloorIndex[]>
> = {
  "from-v1": [0, 1, 2, 3, 4, 5],
  // Skills and environments matter once there are bots to teach and a second
  // computer: the last screen has the way to both.
  new: [0, 1, 2, 5],
};

export const INTRO: Readonly<Record<WhatsNewOpening, Words>> = {
  "from-v1": {
    heading: "Traycer 2.0",
    text: "Your tasks, chats and history came with you. Turn on the lights to see what changed on each floor.",
  },
  new: {
    heading: "Hello from Traycer",
    text: "Bots live here: AI agents that build, fix and review your code on their own, on your computer or in the cloud. Ride up to see what they do.",
  },
};

/** The first screen for somebody new who sets this computer up first. */
export const COMING_IN: Words = {
  heading: "Hello from Traycer",
  text: "Bots live here: AI agents that build, fix and review your code on their own, on your computer or in the cloud. Let yours in, then ride up to see what they do.",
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
    text: "These are your earlier sessions with your agents. Import the ones you want to go on with here.",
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
  text: "You can have a bot for each kind of work. Pick a look for the first one. Its name comes from the task you give it.",
};
