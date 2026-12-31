/**
 * Which `chat.subscribe` minor carries which surface, read off the JSON Schema
 * of the contracts the registry actually negotiates.
 *
 * A stream peer negotiates the highest shared minor and there is no downgrade
 * bridge, so the version IS the behaviour: a surface that leaks one minor down
 * reaches every peer of that minor, and a surface missing from the line that
 * owns it reaches nobody. Two boundaries are pinned here:
 *
 * - `1.9` is mainline's windowed line as the `v1.3.x` staging builds shipped
 *   it (delivery placement, Antigravity anchors), frozen;
 * - `1.10` is provider fallback, minted above it, frozen as the staging
 *   builds shipped it;
 * - `1.11` is the shell host on a resume trigger and on the queued
 *   managed-command item, minted above that;
 * - `1.13` is the `auto` permission mode, minted above THAT. It carries the
 *   whole fallback and shell-host surface too - what it holds back from `1.11`
 *   is the queue and approval-card shape, pinned in `chat-subscribe.test.ts`;
 * - `1.14` is the port-forward surface, minted above `1.13`: the agent's
 *   forwards on the snapshot, the `portForwardsChanged` frame, and the queue
 *   item that reports one going `interrupted`;
 * - `1.15` is the message-delivery surface, minted above `1.14`: the one
 *   `messageDeliveryRestored` client acknowledgement and the
 *   `messageDeliveryChanged` push. Its own shape/freeze coverage lives in
 *   `chat-subscribe-message-delivery-v115.test.ts`; it is listed here only so
 *   the line-count and ceiling assertions below stay truthful;
 * - `1.16` is the approval-tier surface, minted above `1.15`: the optional
 *   `tier` on the approval card's judge reason. It is tolerance, not
 *   projection (written at every minor, dropped by an older decoder), so no
 *   needle can pin a boundary for it; its shape coverage lives in
 *   `chat-subscribe-approval-tier-v116.test.ts` and it is listed here for the
 *   same line-count and ceiling reason as `1.15`;
 * - `1.17` is the sender-host surface, minted above `1.16`, and tolerance for
 *   the same reason `1.16` is; listed for the same line-count and ceiling
 *   reason;
 * - `1.18` is the model-routing surface, minted above `1.17`: the settled
 *   notice's `receipt` and the queue's `pausedReason`, which the older lines
 *   bind frozen schemas without, so needles pin the boundary;
 * - `1.19` is skeleton resume, minted above `1.18`: a claim on the open request
 *   and `retainedRows` on a resumed stream's first chunk. No projected key, so
 *   it is listed for the same line-count and ceiling reason as `1.15`;
 * - `1.20` is the Claude-parity surface, minted above `1.19`: the suggested
 *   prompt, the thinking-tokens estimate and frame, the cron background item
 *   kind, and the approval card's display facts / cautious / rule-forced
 *   keys. Unlike `1.16` these are PROJECTED for an older peer, and the older
 *   lines bind frozen schemas without them, so needles do pin the boundary;
 * - `1.31` is the tool-call `artifact` stamp, minted above `1.30`: the
 *   manifest an inline `traycer_render_inline` artifact showed. PROJECTED,
 *   like `1.23`'s MCP App stamp, so a needle pins the boundary.
 *
 * The needles are searched in the whole stringified schema, both `io`
 * directions, so a leak through ANY binding shows up - a snapshot key, a
 * notice kind reached through a transcript tail or a `range` response, a live
 * `blockDelta` upsert, an `actionAck` vocabulary. A parse-based pin sees only
 * the one frame it builds.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  backgroundItemKindSchema,
  chatActionSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { providerNoticeKindSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";

const chatSubscribeLine = hostStreamRpcRegistry["chat.subscribe"][1];
// The minor each surface was minted on. A line carries a surface from its own
// minor UPWARD - `1.13` is not "not the shell-host line", it is a later one
// that inherits it - so these are thresholds, not equalities. Written as `===`
// they assert that the newest line has LOST the surface below it.
const FALLBACK_MINOR = 10;
const SHELL_HOST_MINOR = 11;
const DRAFT_IMAGE_CAUSE_MINOR = 12;
const AUTO_MINOR = 13;
const PORT_FORWARD_MINOR = 14;
// `1.15` (message delivery), `1.16` (approval tier) and `1.17` (sender host)
// mint no boundary a needle below can pin, so only the ceiling names them.
const APPROVAL_TIER_MINOR = 16;
const SENT_FROM_HOST_MINOR = 17;
// `1.18` (model routing) is the boundary for the receipt / pausedReason needles;
// `1.19` adds only the open-request resume claim and first-chunk retainedRows.
const MODEL_ROUTING_MINOR = 18;
const MODEL_ROUTING_NEEDLES = ['"receipt":', '"pausedReason":'];
// The Claude-parity surfaces: suggested prompt, thinking tokens, cron items,
// approval display facts / cautious / rule-forced.
const CLAUDE_PARITY_MINOR = 20;
// `1.21` is the Command Code line: it adds no key, only which harnesses the
// shapes may name. `1.22` is the open-harness-id line: it adds no key either,
// only reopens the heard-from harness leaves to a string. `1.23` adds the
// tool-call `mcpApp` stamp (pinned below). `1.24` adds the cron
// next-run time, whose `scheduledFor` key already exists on other item kinds;
// `chat-subscribe-cron-next-run-v124.test.ts` pins that arm directly. `1.25`
// adds the bot-conversation request on a user row and the
// `conversation-message` queue item (pinned below). `1.26` adds the
// `task-checkin` queue item (pinned below). `1.27` adds the `task-overdue`
// queue item (pinned below). `1.28` adds `signInParked` on a queued prompt
// (pinned below). `1.29` adds the tool-call `agentMessageDelivery` stamp
// (pinned below). `1.30` lets an `artifact_operation` block and event name
// the html, canvas and file artifact kinds (pinned below). `1.31` adds the
// tool-call `artifact` stamp (pinned below). `1.32` grows the browser
// annotation record with the canvas arm (pinned by
// `chat-subscribe-canvas-annotations-v132.test.ts`). `1.33` widens the
// accumulated-change `artifact` tag to all seven artifact kinds (pinned by
// `checkpoint-artifact-kinds.test.ts`). `1.34` adds the optional `sendWouldQueue` bit (pinned by
// `chat-subscribe-send-would-queue-v134.test.ts`). `1.35` adds the
// `memory-curation` queue item (pinned by
// `chat-subscribe-memory-curation-v135.test.ts`). `1.36` has `1.35`'s frames
// and marks a client that shows both Managed OpenCode rows. `1.37` adds the
// errored-compaction `notApplied` flag (pinned by
// `chat-subscribe-compaction-not-applied-v137.test.ts`). `1.38` adds the
// snapshot's `opencodeLineHeld` (pinned below). `1.39` adds the
// `notification-digest` queue item (pinned by
// `chat-subscribe-notification-digest-v139.test.ts`). `1.40` adds the queued
// steer's restart confirmation and its typed reasons (pinned below). `1.41`
// adds the Ultracode request on live settings tuples; older lines project that
// field away. `1.42` adds the delivery's `worktreeIntent` (pinned by
// `chat-subscribe-delivery-intent-v142.test.ts`). `1.43` adds the `slack` user
// message, which older lines receive as a plain user row, and lets a user row
// say `spoken` (pinned by `chat-subscribe-spoken-v143.test.ts`), and names the
// member's message on a resume divider's trigger (pinned below). `1.44` adds
// provider selection provenance. `1.45` adds a bot's feedback draft origin and
// its channel row's projection (pinned below), and `1.46` adds account-wait
// state to windowed snapshots and turn-state frames. `1.47` adds a queued
// prompt's own `worktreeIntent` to its row and to `queueEdit`. `1.48` adds
// the sandbox setup proposal stamp to a tool call, `1.49` the open request's
// `expected`, and `1.50` the created sandbox's card. `1.51` carries a chat's
// open shells only, and shells on another host, `1.52` a tool call's
// `quotedPersonMessage` and the snapshot's person-write answer, `1.53` a
// bot's `personReaction` stamp and a user row's reaction flag, `1.54` the
// requests an agent raises (pinned below), `1.55` the previous-run
// retirement hold, `1.56` the host half of reactions, with no schema of its
// own, `1.57` external messages and reply status, `1.58` connector
// proposals, `1.59` a send's next steps, `1.60` held records on `loadRange`
// and `range`, `1.61` a host-written card's skill change, `1.62` a trigger
// proposal, `1.63` per-subscriber chat role, access verdict and publication,
// `1.64` the revisioned chat history fact, `1.65` a steer with other
// settings ending the turn and the active turn's `midTurnSettings`, `1.66`
// forwards on any port from 1, `1.67` a Codex chat's goal, `1.68` a waiting
// trigger card, `1.69` the delivery's sender, `1.70` the answer to a secret
// request saved in the environment, `1.71` a send's `spoken` and the same
// mark on a queued prompt (pinned by `chat-subscribe-spoken-send-v171.test.ts`),
// `1.72` Focused view's own index, `1.73` an index suffix, `1.74` a tool call's post, quiet line,
// answered message and webhook card, and `1.75` the text before the first
// snapshot (`openingTranscript`). `1.76` adds outside activity and reading.
// `1.77` includes the owner's other computers in the opening list.
// `1.78` credits worker replies. `1.79` confirms a held range.
// `1.80` reads a send receipt. `1.81` adds provider usage.
// `1.82` carries relayed permission requests.
// Earlier thresholds still read `>=` against the live line.
// `1.83` adds ordered record updates.
const LIVE_MINOR = 83;
// `1.40`: `queueSteerNow.restartConfirmed` on the client frames and
// `actionAck.steerRestartReasons` on the server frames.
const STEER_RESTART_CONFIRM_MINOR = 40;
// `1.28`: the host's sign-in park mark on a queued prompt, server frames only
// (the host sets it; a client never sends a queue item).
const SIGN_IN_PARK_MINOR = 28;
const SIGN_IN_PARK_NEEDLES = ['"signInParked":'];
// `1.31`: the tool-call `artifact` stamp - the manifest an inline
// `traycer_render_inline` artifact showed. Found structurally
// (`toolCallArtifactStampPresent`, defined below), not by a substring
// needle: `'"artifact":'` already appears on every line via the unrelated
// `checkpointArtifactTagSchema` field.
const ARTIFACT_STAMP_MINOR = 31;
// `1.30`: the html-artifacts surface - the artifact kinds an `artifact_operation`
// block and event may name. Found structurally (`artifactOperationKinds`,
// defined below), not by a `'"canvas"'` needle: from `1.32` a browser
// annotation's `source` is the literal `"canvas"` too, which is a different
// fact (where an annotation was captured, not which artifact kind an
// operation touched) and must not read as the kind enum having grown.
const HTML_ARTIFACTS_MINOR = 30;
const HTML_ARTIFACT_KINDS = ["html", "canvas", "file"];
// `1.27`: the task-overdue surface - the queue item's discriminant, its one
// needle for the same reason as the check-in's.
const TASK_OVERDUE_MINOR = 27;
const TASK_OVERDUE_NEEDLES = ['"task-overdue"'];
// `1.35`: the memory-curation surface - the queue item's discriminant, its one
// needle for the same reason as the check-in's.
const MEMORY_CURATION_MINOR = 35;
const MEMORY_CURATION_NEEDLES = ['"memory-curation"'];
// `1.37`: the errored-compaction `notApplied` flag. A property name, so its one
// needle is the quoted key; every earlier line is frozen on the historical
// compaction block and event and must not name it anywhere.
const COMPACTION_NOT_APPLIED_MINOR = 37;
const COMPACTION_NOT_APPLIED_NEEDLES = ['"notApplied"'];
// `1.38`: why a chat stays on its recorded OpenCode line. A property name, so
// its one needle is the quoted key.
const OPENCODE_LINE_HELD_MINOR = 38;
const OPENCODE_LINE_HELD_NEEDLES = ['"opencodeLineHeld"'];
// `1.54`: the requests an agent raises. Server frames carry the snapshot's
// pending list, the request frames and the `request.*` events; client frames
// carry the request actions and the attention signal.
const REQUEST_MINOR = 54;
const REQUEST_SERVER_NEEDLES = [
  '"pendingRequests"',
  '"requestOpened"',
  '"request.opened"',
];
const REQUEST_CLIENT_NEEDLES = ['"requestAnswer"', '"attending"'];
// `1.60`: held records. A `loadRange` names the records its client holds; a
// `range` answer carries their tags and the records it left out. `"omitted":`
// is no needle: an older server frame already has a key of that name, and
// `chat-subscribe-held-records-v160.test.ts` pins that 1.59 drops the range's.
const HELD_RECORDS_MINOR = 60;
const HELD_RECORDS_SERVER_NEEDLES = ['"recordTags":'];
const HELD_RECORDS_CLIENT_NEEDLES = ['"held":'];
// `1.67`: a Codex chat's goal - the snapshot's `codexGoal`, the goal a resume
// divider's trigger names, and the `codexGoalChanged` push. Host-authored, so
// no client frame names them.
const CODEX_GOAL_MINOR = 67;
const CODEX_GOAL_NEEDLES = ['"codexGoal":', '"codexGoalChanged"'];
// `1.68`: a waiting-trigger card. Server frames carry `deferredTriggerProposal`,
// `waitingTriggerStatus` and the dismiss ack; client frames carry the two requests.
const DEFERRED_TRIGGER_MINOR = 68;
const DEFERRED_TRIGGER_SERVER_NEEDLES = [
  '"deferredTriggerProposal":',
  '"waitingTriggerStatus"',
  '"dismissWaitingTrigger"',
];
const DEFERRED_TRIGGER_CLIENT_NEEDLES = [
  '"resolveWaitingTriggers"',
  '"dismissWaitingTrigger"',
];
// `1.26`: the task check-in surface - the queue item's discriminant. The item
// is content-free (it carries no key of its own beside the shared queue-item
// fields), so the discriminant is its one needle.
const TASK_CHECKIN_MINOR = 26;
const TASK_CHECKIN_NEEDLES = ['"task-checkin"'];
// `1.25`: the conversation surface - the user row's request key and the key
// only that request carries, the queue item's discriminant and the key only
// that item carries. (`requestId` is not a needle: a `range` response has
// carried one since `1.8`.) All or none - a line that carried the queue item
// without the row key would show a chip for a request it cannot name.
const CONVERSATION_MINOR = 25;
// `1.29`: the cross-host send state on a tool call, server frames only (the
// host stamps it; a client never sends a body).
const DELIVERY_MINOR = 29;
const DELIVERY_NEEDLES = ['"agentMessageDelivery":'];
// `1.42`: the tool-call `feedbackDraft` stamp, server frames only.
const FEEDBACK_DRAFT_MINOR = 42;
const FEEDBACK_DRAFT_NEEDLES = ['"feedbackDraft":'];
// `1.45`: the host-owned `feedbackDraftOrigin` on the tool call and the
// channel row's `feedbackDraft` projection (its source tuple), server frames
// only. All or none: a line with the card and no origin could not repair it.
const FEEDBACK_DRAFT_ORIGIN_MINOR = 45;
const FEEDBACK_DRAFT_ORIGIN_NEEDLES = [
  '"feedbackDraftOrigin":',
  '"initiatingRequestId":',
];
// `1.43`: the member's message a bot conversation delivery carried, on a
// resume divider's trigger, server frames only.
const RESUME_CONVERSATION_MESSAGE_MINOR = 43;
const RESUME_CONVERSATION_MESSAGE_NEEDLES = ['"conversationMessage":'];
const CONVERSATION_NEEDLES = [
  '"conversationRequest":',
  '"resolvedByMessageId":',
  '"conversation-message"',
  '"conversationId":',
];
// Object keys carry their colon so a needle cannot hit an enum value or a
// description that merely mentions the name; the two literals (`thinkingTokens`
// frame kind, `cron` background kind) are matched with both quotes, which
// `"thinkingTokensEstimate":` and `"cron..."` cannot satisfy by prefix.
// `1.23`: the tool-call `mcpApp` stamp, server frames only (a client never
// sends a body).
const MCP_APP_STAMP_MINOR = 23;
const MCP_APP_STAMP_NEEDLES = ['"mcpApp":'];
const CLAUDE_PARITY_NEEDLES = [
  '"suggestedPrompt":',
  '"thinkingTokensEstimate":',
  '"thinkingTokens"',
  '"displayFacts":',
  '"cautious":',
  '"ruleForced":',
  '"cron"',
];
const MINORS = Object.keys(chatSubscribeLine.versions)
  .map(Number)
  .sort((a, b) => a - b);

// A schema's JSON Schema cannot change during a run, and each of the line's
// minors has about forty tests reading the same two frames: building it per read
// was 42 s of a CI run. Callers only read what this returns.
const canonicalSchemas = new Map<z.ZodType, readonly [unknown, unknown]>();

function canonicalSchemaBothWays(
  schema: z.ZodType,
): readonly [unknown, unknown] {
  const cached = canonicalSchemas.get(schema);
  if (cached !== undefined) return cached;
  const built = [
    toCanonicalJsonSchema(schema, { io: "input", unrepresentable: "any" }),
    toCanonicalJsonSchema(schema, { io: "output", unrepresentable: "any" }),
  ] as const;
  canonicalSchemas.set(schema, built);
  return built;
}

const schemaTexts = new Map<z.ZodType, string>();

function schemaText(schema: z.ZodType): string {
  const cached = schemaTexts.get(schema);
  if (cached !== undefined) return cached;
  const text = canonicalSchemaBothWays(schema)
    .map((json) => JSON.stringify(json))
    .join("\n");
  schemaTexts.set(schema, text);
  return text;
}

// Enum members are derived from the live enums by the rule that names them,
// so a member added later is checked on every line without editing this file;
// the counts below are the tripwire that says the rule still matches.
const fallbackNoticeKinds = providerNoticeKindSchema.options.filter((kind) =>
  kind.startsWith("fallback_"),
);
const fallbackActions = chatActionSchema.options.filter((action) =>
  action.startsWith("fallback."),
);
const fallbackBackgroundKinds = backgroundItemKindSchema.options.filter(
  (kind) => kind.startsWith("fallback-"),
);

// Object keys are matched with their colon, so a needle cannot hit an enum
// value or a description that merely mentions the name.
const FALLBACK_SERVER_NEEDLES = [
  '"pendingFallback":',
  '"pendingReturn":',
  '"lastFailedAttempt":',
  '"lastFallbackOutcome":',
  '"failure":',
  ...[
    ...fallbackNoticeKinds,
    ...fallbackActions,
    ...fallbackBackgroundKinds,
  ].map((member) => JSON.stringify(member)),
];
const FALLBACK_CLIENT_NEEDLES = fallbackActions.map((action) =>
  JSON.stringify(action),
);
const PLACEMENT_NEEDLE = '"deliveryPlacement":';
// The approval card's transient judge stage. `reason` would be the other half,
// but that key name is shared with unrelated frames; `reviewing` is unique to
// the card, and the two are added and frozen together.
const AUTO_APPROVAL_NEEDLE = '"reviewing":';

// The port-forward surface: the snapshot key, the frame kind, the queue item's
// discriminant and the key only that item carries. All four or none - a line
// that carried the queue item without the frame would show a wake chip for a
// forward it has no row for.
const PORT_FORWARD_NEEDLES = [
  '"portForwards":',
  '"portForwardsChanged"',
  '"port-forward"',
  '"forwardId":',
];

// The two shapes the shell host rides, found structurally rather than by a
// `"hostId":` needle - the chat record's own `hostId` is on every line. A
// resume trigger's `managedCommand` is the object carrying `commandId` and
// `monitoring` with no `description` (the tool-call identity has one); the
// queued managed-command item is the object carrying `queueItemId` beside
// `commandId`.
function shellShapes(schema: z.ZodType): {
  shapes: number;
  withHost: number;
} {
  const tally = { shapes: 0, withHost: 0 };
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const properties = record.properties;
    if (properties !== null && typeof properties === "object") {
      const keys = new Set(Object.keys(properties));
      const isTriggerShell =
        keys.has("commandId") &&
        keys.has("monitoring") &&
        !keys.has("description");
      const isQueuedShell = keys.has("queueItemId") && keys.has("commandId");
      if (isTriggerShell || isQueuedShell) {
        tally.shapes += 1;
        if (keys.has("hostId")) tally.withHost += 1;
      }
    }
    for (const value of Object.values(record)) visit(value);
  };
  for (const json of canonicalSchemaBothWays(schema)) visit(json);
  return tally;
}

// Whether any `tool_call` or `tool_call.completed` object node carries its
// OWN `artifact` key, found structurally rather than by a `'"artifact":'`
// needle - that substring already appears on every line via the unrelated,
// much older `artifact: checkpointArtifactTagSchema` field (`subscribe.ts`,
// `subscribe-windowed.ts`), so a plain needle cannot pin this boundary.
function toolCallArtifactStampPresent(schema: z.ZodType): boolean {
  let found = false;
  const visit = (node: unknown): void => {
    if (found || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const record = node as Record<string, unknown>;
    const properties = record.properties;
    if (properties !== null && typeof properties === "object") {
      const propertyKeys = properties as Record<string, unknown>;
      const typeConst = literalSchema.safeParse(propertyKeys.type).data?.const;
      if (
        (typeConst === "tool_call" || typeConst === "tool_call.completed") &&
        Object.hasOwn(propertyKeys, "artifact")
      ) {
        found = true;
        return;
      }
    }
    for (const value of Object.values(record)) visit(value);
  };
  for (const json of canonicalSchemaBothWays(schema)) {
    visit(json);
    if (found) return true;
  }
  return found;
}

function collectStrings(node: unknown, into: Set<string>): void {
  if (typeof node === "string") {
    into.add(node);
    return;
  }
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectStrings(item, into);
    return;
  }
  const record = node as Record<string, unknown>;
  if (Array.isArray(record.enum)) collectStrings(record.enum, into);
  if (typeof record.const === "string") into.add(record.const);
  for (const [key, value] of Object.entries(record)) {
    if (key !== "enum" && key !== "const") collectStrings(value, into);
  }
}

// Every kind an `artifact_operation` block or event can name, read off the
// `kind` property of the shapes whose `type` is that literal. Nothing else on
// a frame, a browser annotation's `source` included, is looked at.
function artifactOperationKinds(schema: z.ZodType): string[] {
  const kinds = new Set<string>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const record = node as Record<string, unknown>;
    const properties = record.properties;
    if (properties !== null && typeof properties === "object") {
      const propertyKeys = properties as Record<string, unknown>;
      const typeConst = literalSchema.safeParse(propertyKeys.type).data?.const;
      if (typeConst === "artifact_operation") {
        collectStrings(propertyKeys.kind, kinds);
      }
    }
    for (const value of Object.values(record)) visit(value);
  };
  for (const json of canonicalSchemaBothWays(schema)) visit(json);
  return [...kinds];
}

const unionArmsSchema = z.object({
  oneOf: z
    .array(z.object({ properties: z.record(z.string(), z.unknown()) }))
    .optional(),
  anyOf: z
    .array(z.object({ properties: z.record(z.string(), z.unknown()) }))
    .optional(),
});
const literalSchema = z.object({ const: z.string() });

function actionAckPropertyNames(serverFrameSchema: z.ZodType): string[] {
  const [, output] = canonicalSchemaBothWays(serverFrameSchema);
  const json = unionArmsSchema.parse(output);
  const arms = json.oneOf ?? json.anyOf ?? [];
  const [ack, ...extra] = arms.filter(
    (arm) =>
      literalSchema.safeParse(arm.properties.kind).data?.const === "actionAck",
  );
  expect(extra).toEqual([]);
  if (ack === undefined) throw new Error("no actionAck arm");
  return Object.keys(ack.properties);
}

// Partition the exhaustive surface checks once so each test file stays
// within the test budget and new lines automatically join the latest set.
type Range = "early" | "middle" | "latest";

export function checkLineSurfaces(range: Range) {
  describe("chat.subscribe line surfaces", () => registerSurfaces(range));
}

function registerSurfaces(range: Range) {
  if (range === "early") {
    it("covers chat.subscribe@1.0 through @1.83 (a line added later cannot drop out)", () => {
      // RESTATED on purpose: this is the change-detector for the line SET, so a
      // derived list would assert the registry against itself. When a new minor
      // lands, extending this by hand is the acknowledgement.
      expect(MINORS).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
        20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37,
        38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55,
        56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73,
        74, 75, 76, 77, 78, 79, 80, 81, 82, 83,
      ]);
      expect(chatSubscribeLine.latestMinor).toBe(LIVE_MINOR);
    });

    it("derives the fallback vocabulary it searches for (5 notice kinds, 2 actions, 1 background kind)", () => {
      expect(fallbackNoticeKinds).toHaveLength(5);
      expect(fallbackActions).toEqual([
        "fallback.holdForChoice",
        "fallback.releaseChoice",
      ]);
      expect(fallbackBackgroundKinds).toEqual(["fallback-wait"]);
    });
  }
  for (const minor of MINORS) {
    const group = minor < 30 ? "early" : minor < 56 ? "middle" : "latest";
    if (range !== group) continue;
    describe(`chat.subscribe@1.${minor}`, () => {
      const { contract } = chatSubscribeLine.versions[minor];
      const carriesFallback = minor >= FALLBACK_MINOR;
      const carriesShellHost = minor >= SHELL_HOST_MINOR;
      const carriesAuto = minor >= AUTO_MINOR;
      const carriesPortForwards = minor >= PORT_FORWARD_MINOR;
      const carriesModelRouting = minor >= MODEL_ROUTING_MINOR;
      const carriesPlacement = minor >= 9;
      const carriesRefusalCause = minor >= DRAFT_IMAGE_CAUSE_MINOR;
      const carriesClaudeParity = minor >= CLAUDE_PARITY_MINOR;
      const carriesMcpAppStamp = minor >= MCP_APP_STAMP_MINOR;
      const carriesConversation = minor >= CONVERSATION_MINOR;
      const carriesSignInPark = minor >= SIGN_IN_PARK_MINOR;
      const carriesDelivery = minor >= DELIVERY_MINOR;
      const carriesSteerRestartConfirm = minor >= STEER_RESTART_CONFIRM_MINOR;

      it(`actionAck ${carriesSteerRestartConfirm ? "carries" : "has no"} the steer restart reasons`, () => {
        expect(
          actionAckPropertyNames(contract.serverFrameSchema).includes(
            "steerRestartReasons",
          ),
        ).toBe(carriesSteerRestartConfirm);
      });

      it(`client frames ${carriesSteerRestartConfirm ? "carry" : "hold back"} the steer restart confirmation`, () => {
        expect(
          schemaText(contract.clientFrameSchema).includes(
            '"restartConfirmed":',
          ),
        ).toBe(carriesSteerRestartConfirm);
      });

      it(`server frames ${carriesDelivery ? "carry" : "hold back"} the cross-host send delivery state`, () => {
        const text = schemaText(contract.serverFrameSchema);
        expect(
          DELIVERY_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual(carriesDelivery ? DELIVERY_NEEDLES : []);
      });

      const carriesFeedbackDraft = minor >= FEEDBACK_DRAFT_MINOR;

      it(`server frames ${carriesFeedbackDraft ? "carry" : "hold back"} the tool-call feedback draft`, () => {
        const text = schemaText(contract.serverFrameSchema);
        expect(
          FEEDBACK_DRAFT_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual(carriesFeedbackDraft ? FEEDBACK_DRAFT_NEEDLES : []);
      });

      const carriesFeedbackDraftOrigin = minor >= FEEDBACK_DRAFT_ORIGIN_MINOR;

      it(`server frames ${carriesFeedbackDraftOrigin ? "carry" : "hold back"} the feedback draft origin`, () => {
        const text = schemaText(contract.serverFrameSchema);
        expect(
          FEEDBACK_DRAFT_ORIGIN_NEEDLES.filter((needle) =>
            text.includes(needle),
          ),
        ).toEqual(
          carriesFeedbackDraftOrigin ? FEEDBACK_DRAFT_ORIGIN_NEEDLES : [],
        );
      });

      const carriesResumeConversationMessage =
        minor >= RESUME_CONVERSATION_MESSAGE_MINOR;

      it(`server frames ${carriesResumeConversationMessage ? "carry" : "hold back"} the member's message on a resume trigger`, () => {
        const text = schemaText(contract.serverFrameSchema);
        expect(
          RESUME_CONVERSATION_MESSAGE_NEEDLES.filter((needle) =>
            text.includes(needle),
          ),
        ).toEqual(
          carriesResumeConversationMessage
            ? RESUME_CONVERSATION_MESSAGE_NEEDLES
            : [],
        );
      });

      it("client frames hold back the delivery state on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          DELIVERY_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      it(`server frames ${carriesSignInPark ? "carry" : "hold back"} the sign-in park mark`, () => {
        const text = schemaText(contract.serverFrameSchema);
        expect(
          SIGN_IN_PARK_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual(carriesSignInPark ? SIGN_IN_PARK_NEEDLES : []);
      });

      it("client frames hold back the sign-in park mark on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          SIGN_IN_PARK_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      it(`server frames ${carriesConversation ? "carry" : "hold back"} the bot-conversation surface`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = CONVERSATION_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(carriesConversation ? CONVERSATION_NEEDLES : []);
      });

      it("client frames hold back the bot-conversation surface on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          CONVERSATION_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      const carriesArtifactStamp = minor >= ARTIFACT_STAMP_MINOR;

      it(`server frames ${carriesArtifactStamp ? "carry" : "hold back"} the tool-call artifact stamp`, () => {
        expect(toolCallArtifactStampPresent(contract.serverFrameSchema)).toBe(
          carriesArtifactStamp,
        );
      });

      it("client frames hold back the artifact stamp on every line", () => {
        expect(toolCallArtifactStampPresent(contract.clientFrameSchema)).toBe(
          false,
        );
      });

      const carriesHtmlArtifacts = minor >= HTML_ARTIFACTS_MINOR;

      it(`server frames ${carriesHtmlArtifacts ? "carry" : "hold back"} the html, canvas and file artifact kinds`, () => {
        const kinds = artifactOperationKinds(contract.serverFrameSchema);
        const found = HTML_ARTIFACT_KINDS.filter((kind) =>
          kinds.includes(kind),
        );
        expect(found).toEqual(carriesHtmlArtifacts ? HTML_ARTIFACT_KINDS : []);
      });

      it("client frames hold back the html, canvas and file artifact kinds on every line", () => {
        const kinds = artifactOperationKinds(contract.clientFrameSchema);
        expect(
          HTML_ARTIFACT_KINDS.filter((kind) => kinds.includes(kind)),
        ).toEqual([]);
      });

      const carriesTaskOverdue = minor >= TASK_OVERDUE_MINOR;

      it(`server frames ${carriesTaskOverdue ? "carry" : "hold back"} the task-overdue queue item`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = TASK_OVERDUE_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(carriesTaskOverdue ? TASK_OVERDUE_NEEDLES : []);
      });

      it("client frames hold back the task-overdue queue item on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          TASK_OVERDUE_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      const carriesMemoryCuration = minor >= MEMORY_CURATION_MINOR;

      it(`server frames ${carriesMemoryCuration ? "carry" : "hold back"} the memory-curation queue item`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = MEMORY_CURATION_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(
          carriesMemoryCuration ? MEMORY_CURATION_NEEDLES : [],
        );
      });

      it("client frames hold back the memory-curation queue item on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          MEMORY_CURATION_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      const carriesCompactionNotApplied = minor >= COMPACTION_NOT_APPLIED_MINOR;

      it(`server frames ${carriesCompactionNotApplied ? "carry" : "hold back"} the compaction notApplied flag`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = COMPACTION_NOT_APPLIED_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(
          carriesCompactionNotApplied ? COMPACTION_NOT_APPLIED_NEEDLES : [],
        );
      });

      it("client frames hold back the compaction notApplied flag on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          COMPACTION_NOT_APPLIED_NEEDLES.filter((needle) =>
            text.includes(needle),
          ),
        ).toEqual([]);
      });

      const carriesOpencodeLineHeld = minor >= OPENCODE_LINE_HELD_MINOR;

      it(`server frames ${carriesOpencodeLineHeld ? "carry" : "hold back"} the snapshot's opencodeLineHeld`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = OPENCODE_LINE_HELD_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(
          carriesOpencodeLineHeld ? OPENCODE_LINE_HELD_NEEDLES : [],
        );
      });

      it("client frames hold back opencodeLineHeld on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          OPENCODE_LINE_HELD_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      const carriesRequests = minor >= REQUEST_MINOR;

      it(`server frames ${carriesRequests ? "carry" : "hold back"} agent requests`, () => {
        const text = schemaText(contract.serverFrameSchema);
        expect(
          REQUEST_SERVER_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual(carriesRequests ? REQUEST_SERVER_NEEDLES : []);
      });

      it(`client frames ${carriesRequests ? "carry" : "hold back"} the request actions`, () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          REQUEST_CLIENT_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual(carriesRequests ? REQUEST_CLIENT_NEEDLES : []);
      });

      const carriesHeldRecords = minor >= HELD_RECORDS_MINOR;

      it(`server frames ${carriesHeldRecords ? "carry" : "hold back"} record tags`, () => {
        const text = schemaText(contract.serverFrameSchema);
        expect(
          HELD_RECORDS_SERVER_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual(carriesHeldRecords ? HELD_RECORDS_SERVER_NEEDLES : []);
      });

      it(`client frames ${carriesHeldRecords ? "carry" : "hold back"} the held records`, () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          HELD_RECORDS_CLIENT_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual(carriesHeldRecords ? HELD_RECORDS_CLIENT_NEEDLES : []);
      });

      const carriesCodexGoal = minor >= CODEX_GOAL_MINOR;

      it(`server frames ${carriesCodexGoal ? "carry" : "hold back"} a Codex chat's goal`, () => {
        const text = schemaText(contract.serverFrameSchema);
        expect(
          CODEX_GOAL_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual(carriesCodexGoal ? CODEX_GOAL_NEEDLES : []);
      });

      it("client frames hold back a Codex chat's goal on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          CODEX_GOAL_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      const carriesDeferredTrigger = minor >= DEFERRED_TRIGGER_MINOR;

      it(`frames ${carriesDeferredTrigger ? "carry" : "hold back"} the waiting-trigger card`, () => {
        const found = (needles: string[], schema: z.ZodType) =>
          needles.filter((needle) => schemaText(schema).includes(needle));
        expect(
          found(DEFERRED_TRIGGER_SERVER_NEEDLES, contract.serverFrameSchema),
        ).toEqual(
          carriesDeferredTrigger ? DEFERRED_TRIGGER_SERVER_NEEDLES : [],
        );
        expect(
          found(DEFERRED_TRIGGER_CLIENT_NEEDLES, contract.clientFrameSchema),
        ).toEqual(
          carriesDeferredTrigger ? DEFERRED_TRIGGER_CLIENT_NEEDLES : [],
        );
      });

      const carriesTaskCheckin = minor >= TASK_CHECKIN_MINOR;

      it(`server frames ${carriesTaskCheckin ? "carry" : "hold back"} the task-checkin queue item`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = TASK_CHECKIN_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(carriesTaskCheckin ? TASK_CHECKIN_NEEDLES : []);
      });

      it("client frames hold back the task-checkin queue item on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          TASK_CHECKIN_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      it(`server frames ${carriesClaudeParity ? "carry" : "hold back"} every Claude-parity surface`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = CLAUDE_PARITY_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(carriesClaudeParity ? CLAUDE_PARITY_NEEDLES : []);
      });

      it(`server frames ${carriesMcpAppStamp ? "carry" : "hold back"} the tool-call MCP App stamp`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = MCP_APP_STAMP_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(carriesMcpAppStamp ? MCP_APP_STAMP_NEEDLES : []);
      });

      it("client frames hold back the MCP App stamp on every line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          MCP_APP_STAMP_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      it("client frames hold back the Claude-parity surface on every line (host-authored)", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          CLAUDE_PARITY_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      it(`server frames ${carriesFallback ? "carry" : "hold back"} every provider-fallback surface`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = FALLBACK_SERVER_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(carriesFallback ? FALLBACK_SERVER_NEEDLES : []);
      });

      it(`client frames ${carriesFallback ? "accept" : "reject"} the fallback grace-menu actions`, () => {
        const text = schemaText(contract.clientFrameSchema);
        const found = FALLBACK_CLIENT_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(carriesFallback ? FALLBACK_CLIENT_NEEDLES : []);
      });

      it(`server frames ${carriesPlacement ? "carry" : "hold back"} autonomous-resume delivery placement`, () => {
        expect(
          schemaText(contract.serverFrameSchema).includes(PLACEMENT_NEEDLE),
        ).toBe(carriesPlacement);
      });

      it(`actionAck ${carriesFallback ? "carries" : "has no"} the grace-hold lease token`, () => {
        expect(
          actionAckPropertyNames(contract.serverFrameSchema).includes("token"),
        ).toBe(carriesFallback);
      });

      it(`actionAck ${carriesRefusalCause ? "carries" : "has no"} the draft-image refusal cause`, () => {
        expect(
          actionAckPropertyNames(contract.serverFrameSchema).includes("cause"),
        ).toBe(carriesRefusalCause);
      });

      it(`server frames ${carriesShellHost ? "carry" : "hold back"} the shell host on every shell shape`, () => {
        const { shapes, withHost } = shellShapes(contract.serverFrameSchema);
        // Every line reaches a resume trigger through its chat tree, so the
        // walk must find something - a zero here means the finder is wrong,
        // not that the line is clean.
        expect(shapes).toBeGreaterThan(0);
        expect(withHost).toBe(carriesShellHost ? shapes : 0);
      });

      it(`server frames ${carriesAuto ? "carry" : "hold back"} the approval card's judge stage`, () => {
        expect(
          schemaText(contract.serverFrameSchema).includes(AUTO_APPROVAL_NEEDLE),
        ).toBe(carriesAuto);
      });

      it(`server frames ${carriesPortForwards ? "carry" : "hold back"} every port-forward surface`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = PORT_FORWARD_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(carriesPortForwards ? PORT_FORWARD_NEEDLES : []);
      });

      it(`server frames ${carriesModelRouting ? "carry" : "hold back"} the receipt and pausedReason keys`, () => {
        const text = schemaText(contract.serverFrameSchema);
        const found = MODEL_ROUTING_NEEDLES.filter((needle) =>
          text.includes(needle),
        );
        expect(found).toEqual(carriesModelRouting ? MODEL_ROUTING_NEEDLES : []);
      });

      it("client frames carry neither the receipt nor the pausedReason key on any line", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          MODEL_ROUTING_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });

      it("client frames hold back the port-forward surface on every line (a forward is stopped over portForward.stop)", () => {
        const text = schemaText(contract.clientFrameSchema);
        expect(
          PORT_FORWARD_NEEDLES.filter((needle) => text.includes(needle)),
        ).toEqual([]);
      });
    });
  }
}
