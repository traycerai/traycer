import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ConnectorLine } from "@traycer/protocol/persistence/epic/outside-conversation";
import { mountFixturePage } from "./chat-tree-fixture-session";
import { OutsideEventBot } from "./outside-event-bot";
import { SENTRY_ISSUES } from "./outside-service";
import { SavedConversation } from "./saved-conversation";
import { savedToolCall, savedTurn } from "./saved-conversation-messages";

/**
 * A bot that changed what it listens to, or who gets a service's events, and
 * then said so: `?scene=watching`, `?scene=handed-over`, `?scene=handed-back`.
 * `?scene=ask` is a bot that may not set up a trigger by itself yet.
 */

const BOT_NAME = "Incident triage";
const TRIGGER_ID = "trigger-1";

const WATCHING: Scene = {
  line: {
    kind: "watching",
    provider: "sentry",
    bindingId: TRIGGER_ID,
    line: "All projects · Issue created · All levels",
  },
  message:
    "I’m watching all projects for new issues, about 212 a week. 38 are open now.",
  nextSteps: ["Look at the worst one"],
  onReply: false,
};
const HANDED_OVER: Scene = {
  line: {
    kind: "receiver",
    provider: "sentry",
    receiver: { chatId: "worker-1", name: "Sentry triage" },
  },
  message: "Done. My worker Sentry triage gets them now.",
  onReply: false,
};
const HANDED_BACK: Scene = {
  line: { kind: "receiver", provider: "sentry", receiver: null },
  message: "Sentry triage was deleted. I get the Sentry issues again.",
  onReply: true,
};

interface Scene {
  readonly line: ConnectorLine;
  readonly message: string;
  readonly nextSteps?: string[];
  readonly onReply: boolean;
}

function sceneNamed(name: string | null): Scene {
  if (name === "handed-over") return HANDED_OVER;
  return name === "handed-back" ? HANDED_BACK : WATCHING;
}

function told({ line, message, nextSteps, onReply }: Scene) {
  const reply = savedToolCall("reply-1", "traycer_reply", 1_020, {
    detail: "Reply",
    stamps: {
      ...(nextSteps === undefined ? {} : { nextSteps }),
      ...(onReply ? { connectorLine: line } : {}),
      agentMessageSend: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message,
        responseId: null,
        expectReply: false,
      },
    },
  });
  if (onReply) return [reply];
  return [
    savedToolCall("trigger-call-1", "traycer_propose_trigger", 1_010, {
      detail: "Set a trigger",
      stamps: { connectorLine: line },
    }),
    reply,
  ];
}

const ASKED = [
  savedToolCall("trigger-call-1", "traycer_propose_trigger", 1_010, {
    detail: "Set a trigger",
    stamps: {
      triggerProposal: {
        catalogueId: "sentry",
        scopeKey: "all",
        scopeLabel: "All projects",
        eventKind: "issue.created",
        filters: {},
        reason: "Look into every new issue.",
        installSnapshot: {
          state: "connected",
          installKeys: ["sentry-install"],
        },
        dismissed: false,
        heldBecause: "allow",
      },
    },
  }),
];

const scene = new URLSearchParams(window.location.search).get("scene");
const asks = scene === "ask";
const messages = [
  savedTurn("turn-1", BOT_NAME, asks ? ASKED : told(sceneNamed(scene))),
];
mountFixturePage(() => (
  <OutsideEventBot
    service={SENTRY_ISSUES}
    bindingId={TRIGGER_ID}
    paused={false}
    added={!asks}
  >
    <SavedConversation
      botName={BOT_NAME}
      kind="bot"
      messages={messages}
      hidden={null}
    />
  </OutsideEventBot>
));
