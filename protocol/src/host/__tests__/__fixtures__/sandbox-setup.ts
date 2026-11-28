import type {
  SandboxSetupRecordTaskStartedRequest,
  SandboxSetupSubscribeOpenRequest,
  SandboxSetupSubscribeServerFrame,
  SandboxSetupTaskCard,
  SandboxSetupToolSwitch,
} from "../../sandbox-setup";
import type { ConnectionManifest } from "@traycer/protocol/framework/index";
import type { SandboxSetupTaskStartedEvent } from "@traycer/protocol/persistence/epic/chat-events";
import { z } from "zod";

/** Catalog slice copied from Desktop 1.5.4 at the immutable release commit. */
export const desktop154SandboxSetupCatalog = {
  release: "desktop-v1.5.4",
  commit: "b7a5f5ca2dae93bdb127482822651815e9136e87",
  unary: { "terminal.list": { major: 1, minor: 0 } },
  stream: { "chat.subscribe": { major: 1, minor: 41 } },
} as const satisfies {
  readonly release: string;
  readonly commit: string;
  readonly unary: ConnectionManifest;
  readonly stream: ConnectionManifest;
};

export const sandboxSetupEpicId = "epic-1";
export const sandboxSetupChatId = "task-chat-1";
export const sandboxSetupSetupEpicId = "setup-epic-1";
export const sandboxSetupRepository = { owner: "traycerai", repo: "traycer" };
export const sandboxSetupVersionId = "11111111-1111-4111-8111-111111111111";
export const sandboxSetupBaseVersionId = "22222222-2222-4222-8222-222222222222";
export const sandboxSetupEnvironmentId = "environment-1";

export const sandboxSetupTaskSubscribeOpen = {
  kind: "task",
  epicId: sandboxSetupEpicId,
} satisfies SandboxSetupSubscribeOpenRequest;

export const sandboxSetupOfferCards = {
  unlinked: {
    kind: "offer",
    repository: sandboxSetupRepository,
  },
  originOnly: {
    kind: "offer",
    repository: sandboxSetupRepository,
    originChatId: sandboxSetupChatId,
  },
  linked: {
    kind: "offer",
    repository: sandboxSetupRepository,
    originChatId: sandboxSetupChatId,
    setupEpicId: sandboxSetupSetupEpicId,
  },
} satisfies Record<"unlinked" | "originOnly" | "linked", SandboxSetupTaskCard>;

export const sandboxSetupReviewCard = {
  kind: "review",
  repository: sandboxSetupRepository,
  versionId: sandboxSetupVersionId,
} satisfies SandboxSetupTaskCard;

export const sandboxSetupReviewCardWithUnknownAuthorFields = {
  ...sandboxSetupReviewCard,
  authorId: "author-only-user-id",
  authorChatId: "author-only-chat-id",
  chatId: sandboxSetupChatId,
  setupChat: { epicId: sandboxSetupEpicId, chatId: "author-only-chat-id" },
};

export const sandboxSetupToolSwitch: SandboxSetupToolSwitch = {
  switchId: "switch-1",
  createdAt: 1_700_000_000_000,
  changes: [{ tool: "node", previous: "20.0.0", current: "22.0.0" }],
};

export const sandboxSetupTaskFrames = {
  unavailable: {
    kind: "task",
    hasBinaryPayload: false,
    state: null,
  },
  offer: {
    kind: "task",
    hasBinaryPayload: false,
    state: { cards: [sandboxSetupOfferCards.unlinked], toolSwitches: [] },
  },
  linkedOffer: {
    kind: "task",
    hasBinaryPayload: false,
    state: { cards: [sandboxSetupOfferCards.linked], toolSwitches: [] },
  },
  reviewInput: {
    kind: "task",
    hasBinaryPayload: false,
    state: {
      cards: [sandboxSetupReviewCardWithUnknownAuthorFields],
      toolSwitches: [],
    },
  },
  review: {
    kind: "task",
    hasBinaryPayload: false,
    state: { cards: [sandboxSetupReviewCard], toolSwitches: [] },
  },
  toolSwitch: {
    kind: "task",
    hasBinaryPayload: false,
    state: { cards: [], toolSwitches: [sandboxSetupToolSwitch] },
  },
} satisfies Record<string, SandboxSetupSubscribeServerFrame>;

export const sandboxSetupRecordTaskStartedRequest = {
  epicId: sandboxSetupEpicId,
  chatId: sandboxSetupChatId,
  setupEpicId: sandboxSetupSetupEpicId,
  repository: sandboxSetupRepository,
} satisfies SandboxSetupRecordTaskStartedRequest;

export const sandboxSetupTaskStartedEvent = {
  eventId: "event-task-started-1",
  type: "sandboxSetup.taskStarted",
  timestamp: 1_700_000_000_000,
  clientActionId: null,
  actor: null,
  message: null,
  turnId: null,
  messageId: null,
  queueItemId: null,
  approvalId: null,
  blockId: null,
  severity: "info",
  metadata: {
    setupEpicId: sandboxSetupSetupEpicId,
    repository: sandboxSetupRepository,
  },
} satisfies SandboxSetupTaskStartedEvent;

export const sandboxSetupProposalStamp = {
  versionId: sandboxSetupVersionId,
  environmentId: sandboxSetupEnvironmentId,
};

export const sandboxSetupProposalRepositories = [
  { ...sandboxSetupRepository, path: "/workspace/traycer" },
  {
    owner: "traycerai",
    repo: "traycer-website",
    path: "/workspace/traycer-website",
  },
] as const;

/** The harness's raw Propose input; the accumulator derives persisted display data. */
export const sandboxSetupProposeInput = {
  scriptPath: ".sandbox/setup.sh",
  proposalRepositories: sandboxSetupProposalRepositories,
  baseVersionId: sandboxSetupBaseVersionId,
  turnOnCount: 4,
};

export const sandboxSetupProposeToolCallStarted = {
  type: "tool_call.started",
  blockId: "tool-call-propose-1",
  timestamp: 1_700_000_000_000,
  startedAt: 1_700_000_000_000,
  toolName: "Propose",
  input: sandboxSetupProposeInput,
};

export const sandboxSetupProposeToolCallCompleted = {
  type: "tool_call.completed",
  blockId: "tool-call-propose-1",
  timestamp: 1_700_000_000_001,
  toolName: "Propose",
  sandboxSetupProposal: sandboxSetupProposalStamp,
};

/** Offer-card slice of the peer contract before originChatId existed. */
export const sandboxSetupOfferCardSchemaPreOriginChat = z.object({
  kind: z.literal("offer"),
  repository: z.object({
    owner: z.string().min(1),
    repo: z.string().min(1),
  }),
});
