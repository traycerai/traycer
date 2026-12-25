import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { mountFixturePage } from "./chat-tree-fixture-session";
import { OutsideEventBot } from "./outside-event-bot";
import type { OutsideService } from "./outside-service";
import { SavedConversation } from "./saved-conversation";
import {
  SAVED_CONVERSATION_VIEWER_ID,
  savedToolCall,
  savedTurn,
} from "./saved-conversation-messages";

/**
 * What a bot proposes to watch in GitLab: `?scene=c-allow` its first trigger,
 * `c-hello` one it suggests once GitLab is connected, `c-hello-on` the same
 * once it may set up triggers by itself, `c-raise` one that a person paused.
 */

const BOT_NAME = "Reviewer";
const TRIGGER_ID = "trigger-1";
const INSTALL_KEY = "gitlab-install";
const ASKED_AT = new Date().setHours(10, 14, 0, 0);

const event = (kind: string, label: string) => ({
  kind,
  label,
  sender: "either" as const,
  requiresExistingConversation: false,
  addressesBot: false,
  parameters: [],
});
const DESCRIPTORS: ConnectorTriggerDescriptors = {
  providers: [
    {
      provider: "gitlab",
      bindingSchema: {
        scopeKinds: ["project", "all"],
        triggers: [
          event("merge_request.opened", "New merge requests"),
          event("pipeline.failed", "Failed pipelines"),
        ],
      },
      installs: [{ installKey: INSTALL_KEY, accountDisplayName: "sam-acme" }],
    },
  ],
};

interface Scene {
  readonly person: string;
  readonly bot: string | null;
  readonly trigger:
    | { readonly line: string }
    | Pick<
        TriggerProposalStamp,
        "scopeKey" | "scopeLabel" | "eventKind" | "heldBecause"
      >;
}

const HELLO =
  "GitLab is connected. Write @reviewer-acme on any merge request or issue.";
// The server gives every project the name "all".
const EVERY_PROJECT = { scopeKey: "all", scopeLabel: "all" } as const;

const SCENES: Readonly<Record<string, Scene>> = {
  "c-allow": {
    person: "Review every new merge request in acme/web.",
    bot: null,
    trigger: {
      scopeKey: "project:101",
      scopeLabel: "acme/web",
      eventKind: "merge_request.opened",
      heldBecause: "allow",
    },
  },
  "c-hello": {
    person: "Connect GitLab.",
    bot: HELLO,
    trigger: {
      ...EVERY_PROJECT,
      eventKind: "merge_request.opened",
      heldBecause: "allow",
    },
  },
  "c-hello-on": {
    person: "Connect GitLab.",
    bot: HELLO,
    trigger: { line: "All connected projects · New merge requests" },
  },
  "c-raise": {
    person:
      "The nightly build on acme/infra breaks a lot this week. Can you keep an eye on it?",
    bot: null,
    trigger: {
      scopeKey: "project:102",
      scopeLabel: "acme/infra",
      eventKind: "pipeline.failed",
      heldBecause: "paused",
    },
  },
};

function said(text: string) {
  return savedToolCall("reply-1", "traycer_reply", ASKED_AT, {
    detail: "Reply",
    stamps: {
      agentMessageSend: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message: text,
        responseId: null,
        expectReply: false,
      },
    },
  });
}

function proposed({ trigger }: Scene) {
  return savedToolCall("trigger-call-1", "traycer_propose_trigger", ASKED_AT, {
    detail: "Set a trigger",
    stamps:
      "line" in trigger
        ? {
            connectorLine: {
              kind: "watching",
              provider: "gitlab",
              bindingId: TRIGGER_ID,
              line: trigger.line,
            },
          }
        : {
            triggerProposal: {
              ...trigger,
              catalogueId: "gitlab",
              filters: {},
              reason: "Keep an eye on it.",
              installSnapshot: {
                state: "connected",
                installKeys: [INSTALL_KEY],
              },
              dismissed: false,
            },
          },
  });
}

function conversation(scene: Scene): readonly Message[] {
  return [
    {
      role: "user",
      messageId: "person-1",
      sender: { type: "user", userId: SAVED_CONVERSATION_VIEWER_ID },
      message: {
        kind: "user",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: scene.person }],
            },
          ],
        },
        browserAnnotations: [],
      },
      timestamp: ASKED_AT - 60_000,
      sessionAnchor: null,
    },
    {
      ...savedTurn("turn-1", BOT_NAME, [
        ...(scene.bot === null ? [] : [said(scene.bot)]),
        proposed(scene),
      ]),
      startedAt: ASKED_AT,
      timestamp: ASKED_AT,
    },
  ];
}

const name = new URLSearchParams(window.location.search).get("scene") ?? "";
if (!Object.hasOwn(SCENES, name)) throw new Error(`No scene ${name}`);
const scene = SCENES[name];
const added = "line" in scene.trigger;
const SERVICE: OutsideService = {
  provider: "gitlab",
  installKey: INSTALL_KEY,
  scopeKey: "line" in scene.trigger ? "all" : scene.trigger.scopeKey,
  eventKind:
    "line" in scene.trigger ? "merge_request.opened" : scene.trigger.eventKind,
  descriptors: DESCRIPTORS,
};
const messages = conversation(scene);
mountFixturePage(() => (
  <OutsideEventBot
    service={SERVICE}
    bindingId={TRIGGER_ID}
    paused={false}
    added={added}
  >
    <SavedConversation
      botName={BOT_NAME}
      kind="bot"
      messages={messages}
      hidden={null}
    />
  </OutsideEventBot>
));
