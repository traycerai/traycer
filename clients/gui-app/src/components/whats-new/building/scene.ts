import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import discordMark from "@/assets/connector-marks/discord-dark.svg?no-inline";
import githubMark from "@/assets/connector-marks/github-dark.svg?no-inline";
import gitlabMark from "@/assets/connector-marks/gitlab.png?no-inline";
import jiraMark from "@/assets/connector-marks/jira.svg?no-inline";
import linearMark from "@/assets/connector-marks/linear-dark.svg?no-inline";
import slackMark from "@/assets/connector-marks/slack.svg?no-inline";
import teamsMark from "@/assets/connector-marks/teams.svg?no-inline";
import telegramMark from "@/assets/connector-marks/telegram.svg?no-inline";

/** Somebody new is never told about version 1. */
export type WhatsNewOpening = "from-v1" | "new";

/** The floors, from the ground up. */
export const FLOOR = {
  bots: 0,
  calls: 1,
  connectors: 2,
  factories: 3,
  environments: 4,
  sandboxes: 5,
} as const;
export type FloorIndex = (typeof FLOOR)[keyof typeof FLOOR];
export const FLOORS_UP: readonly FloorIndex[] = Object.values(FLOOR);
/** The setup of a computer, for somebody whose first launch this is. */
export type SetupStep = "agents" | "work";
export type TourStep = "intro" | SetupStep | "lighting" | FloorIndex | "end";

export type ServiceId =
  | "slack"
  | "teams"
  | "discord"
  | "telegram"
  | "github"
  | "gitlab"
  | "linear"
  | "jira";

export interface TourService {
  readonly id: ServiceId;
  readonly label: string;
  /** The cable's colour. */
  readonly color: string;
  readonly mark: string;
}

/** In the order their sockets sit on the switchboard. */
export const TOUR_SERVICES: readonly TourService[] = [
  { id: "slack", label: "Slack", color: "#e0a6d6", mark: slackMark },
  { id: "teams", label: "Teams", color: "#8f95f0", mark: teamsMark },
  { id: "discord", label: "Discord", color: "#8a95f7", mark: discordMark },
  { id: "telegram", label: "Telegram", color: "#5bb8ea", mark: telegramMark },
  { id: "github", label: "GitHub", color: "#d5e2e6", mark: githubMark },
  { id: "gitlab", label: "GitLab", color: "#f59a5b", mark: gitlabMark },
  { id: "linear", label: "Linear", color: "#a9b0f5", mark: linearMark },
  { id: "jira", label: "Jira", color: "#62a0f7", mark: jiraMark },
];

/** What is said in the example call, at seconds after the floor's light. */
export interface CallLine {
  readonly by: "bot" | "you";
  readonly how: "spoken" | "typed";
  readonly line: string;
  readonly at: number;
  /** How long it takes to say. */
  readonly lasts: number;
}

/** When the phone is picked up, and when it is put down again. */
export const CALL_STARTS = 1.9;
export const CALL_ENDS = 12.8;
export const CALL: readonly CallLine[] = [
  {
    by: "bot",
    how: "spoken",
    line: "It’s fixed. You can try again without reloading.",
    at: 2.2,
    lasts: 2.4,
  },
  {
    by: "you",
    how: "spoken",
    line: "Does it work on a phone too?",
    at: 4.8,
    lasts: 1.6,
  },
  {
    by: "bot",
    how: "spoken",
    line: "Yes. I tried it on one.",
    at: 6.6,
    lasts: 1.6,
  },
  {
    by: "you",
    how: "typed",
    line: "Open the pull request.",
    at: 9.6,
    lasts: 0,
  },
  {
    by: "bot",
    how: "spoken",
    line: "Done. It’s waiting for your review.",
    at: 10.1,
    lasts: 2,
  },
];

/** What the building draws. */
export interface TourScene {
  readonly opening: WhatsNewOpening;
  readonly step: TourStep;
  /** Whether the light of the floor in view is on. */
  readonly lamp: boolean;
  /** Counts the times the person had the floor in view play again. */
  readonly round: number;
  /** Whether the bot of the sandbox has been sent its message. */
  readonly woken: boolean;
  /** The bot that rides along. */
  readonly look: ChatAppearance;
  /** The person's own bots, which wait on the roof with it. */
  readonly friends: readonly ChatAppearance[];
  /** The bot that rides along is being dressed, on the billboard. */
  readonly making: boolean;
  /** A bot for each agent that is on, which the setup lets in. */
  readonly crew: readonly ChatAppearance[];
  /** How many earlier sessions the setup has found, a box each. */
  readonly boxes: number;
}

export const isSetupStep = (step: TourStep | "making"): step is SetupStep =>
  step === "agents" || step === "work";

export const floorOf = (step: TourStep): FloorIndex | null =>
  typeof step === "number" ? step : null;

/** The room in view. The setup is done on the ground floor. */
export const roomOf = (step: TourStep): FloorIndex | null =>
  isSetupStep(step) ? 0 : floorOf(step);
