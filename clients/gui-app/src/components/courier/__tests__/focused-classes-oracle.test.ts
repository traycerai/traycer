import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { focusedTurnBody } from "@traycer/protocol/persistence/chat-transcript/focused-body";
import { type FocusedSliceModel } from "@traycer/protocol/persistence/chat-transcript/focused-turn";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { type ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import {
  courierSegmentTime,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import {
  agentSender,
  generateChat,
  makeEvent,
  makeUserMessage,
  PLAIN_DOC,
  type RawBlock,
} from "./support/focused-chat-generator";
import {
  drawnView,
  focusedTurns,
  PEER_SETS,
  reduceChat,
  reducedRowDigests,
} from "./support/focused-turn-fixtures";

const TURN_COUNT = 240;

/** How many generated turns are sent whole, by why. */
const DECLINED_TURNS: Readonly<Record<string, number>> = {
  "nested-reaction": 2,
};

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Assistant",
    providerLabel: "Provider",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

/** `value` as text two equal views share, its maps and sets spelled out. */
function asData(value: unknown): string {
  return JSON.stringify(value, (_key, held: unknown) =>
    held instanceof Map || held instanceof Set ? [...held] : held,
  );
}

function summarizeBlocks(rawBlocks: readonly RawBlock[]): string {
  return JSON.stringify(
    rawBlocks.map((block) => ({
      id: block["blockId"],
      type: block["type"],
      parent: block["parentBlockId"] ?? null,
      code: block["code"] ?? null,
      status: block["status"],
    })),
  );
}

type SeedFact =
  | "liftedNestedSend"
  | "promotedToolCard"
  | "anchorOnNonLastSlice"
  | "suppressedSpawnOrEdit"
  | "hiddenCodexRetrySlice"
  | "receiptNoticeWithAnchor"
  | "nestedPrefixEditOverlap"
  | "homedAcrossSteer"
  | "pendingInterview"
  | "decorationOnlySlice"
  | "codexRetryLifecycle";

const SEED_FACTS: readonly SeedFact[] = [
  "liftedNestedSend",
  "promotedToolCard",
  "anchorOnNonLastSlice",
  "suppressedSpawnOrEdit",
  "hiddenCodexRetrySlice",
  "receiptNoticeWithAnchor",
  "nestedPrefixEditOverlap",
  "homedAcrossSteer",
  "pendingInterview",
  "decorationOnlySlice",
  "codexRetryLifecycle",
];

/**
 * What the oracle holds of the rows sent whole and of the bot's reactions
 * under a card: a `full` row is a recovery reply and one the app draws; a
 * slice with a reaction under a card is never `full` or `none`.
 */
function checkFullRows(input: {
  readonly seed: number;
  readonly rawBlocks: readonly RawBlock[];
  readonly descriptors: readonly TranscriptRowDescriptor[];
  readonly classByRowId: ReadonlyMap<string, string | undefined>;
  readonly drawnByApp: ReadonlySet<string>;
}): {
  readonly unexplained: string[];
  readonly hidden: string[];
  readonly nestedReactionSlices: number;
} {
  const rawById = new Map(
    input.rawBlocks.map((block) => [String(block["blockId"]), block]),
  );
  const hangsUnder = (block: RawBlock, ids: ReadonlySet<string>): boolean => {
    const seen = new Set<string>();
    let parent = block["parentBlockId"];
    while (typeof parent === "string" && !seen.has(parent)) {
      if (ids.has(parent)) return true;
      seen.add(parent);
      parent = rawById.get(parent)?.["parentBlockId"];
    }
    return false;
  };
  const isNestedReaction = (block: RawBlock): boolean =>
    block["type"] === "tool_call" &&
    block["personReaction"] !== undefined &&
    typeof block["parentBlockId"] === "string" &&
    rawById.has(block["parentBlockId"]);
  const isRecoveryReply = (block: RawBlock): boolean =>
    block["type"] === "text" && block["externalReply"] !== undefined;
  const unexplained: string[] = [];
  const hidden: string[] = [];
  let nestedReactionSlices = 0;
  for (const descriptor of input.descriptors) {
    const where = `seed=${input.seed} row=${descriptor.rowId}`;
    if (descriptor.source.kind !== "assistant-slice") {
      if (input.classByRowId.get(descriptor.rowId) === "full") {
        unexplained.push(where);
      }
      continue;
    }
    const own = new Set(descriptor.source.blockIds);
    const members = input.rawBlocks.filter(
      (block) => own.has(String(block["blockId"])) || hangsUnder(block, own),
    );
    const cls = input.classByRowId.get(descriptor.rowId);
    if (members.some(isNestedReaction)) {
      nestedReactionSlices += 1;
      if (cls === "none" || cls === "full") {
        unexplained.push(`${where}: nested reaction slice is ${cls}`);
      }
    }
    if (cls !== "full") continue;
    if (!members.some(isRecoveryReply)) unexplained.push(where);
    else if (!input.drawnByApp.has(descriptor.rowId)) hidden.push(where);
  }
  return { unexplained, hidden, nestedReactionSlices };
}

describe("focusedRowClasses oracle against rendered-messages + projectCourierTranscript", () => {
  it(`agrees with the real renderer across ${TURN_COUNT} generated turns`, () => {
    const mismatches: string[] = [];
    const unexplainedFull: string[] = [];
    const hiddenFull: string[] = [];
    let nestedReactionSlices = 0;
    let totalAssistantSlices = 0;
    let drawnAssistantSlices = 0;
    let hiddenAssistantSlices = 0;
    const seedCounts: Record<SeedFact, number> = {
      liftedNestedSend: 0,
      promotedToolCard: 0,
      anchorOnNonLastSlice: 0,
      suppressedSpawnOrEdit: 0,
      hiddenCodexRetrySlice: 0,
      receiptNoticeWithAnchor: 0,
      nestedPrefixEditOverlap: 0,
      homedAcrossSteer: 0,
      pendingInterview: 0,
      decorationOnlySlice: 0,
      codexRetryLifecycle: 0,
    };

    for (let seed = 1; seed <= TURN_COUNT; seed += 1) {
      const generated = generateChat(seed);
      const facts: Record<SeedFact, boolean> = {
        liftedNestedSend: false,
        promotedToolCard: false,
        anchorOnNonLastSlice: false,
        suppressedSpawnOrEdit: false,
        hiddenCodexRetrySlice: false,
        receiptNoticeWithAnchor: false,
        nestedPrefixEditOverlap: generated.hasNestedPrefixEditOverlap,
        homedAcrossSteer: generated.hasHomedAcrossSteer,
        pendingInterview: false,
        decorationOnlySlice: false,
        codexRetryLifecycle: generated.hasCodexRetryLifecycle,
      };
      const input: RenderedMessagesInput = {
        messages: [...generated.messages],
        events: [...generated.events],
        rowContext: {},
        pendingUserMessages: [],
        withdrawnMessageId: null,
        liveAssistantMessage: null,
        activeTurn: null,
        runStatus: "idle",
        setupCardWindows: [],
        epicId: "epic-1",
        ownerId: "chat-1",
        ownerKind: "chat",
        viewTabId: "tab-1",
      };

      const { result, unmount } = renderHook(() =>
        useRenderedMessages(input, DISPLAY_CONTEXT),
      );
      const rendered = result.current;
      unmount();

      const drawn = projectCourierTranscript({
        exchangePeers: NO_EXCHANGE_PEERS,
        messages: rendered,
        judgingApprovalIds: new Set(),
      });
      const drawnByApp = new Set(drawn.map((row) => row.id));
      const drawnRowById = new Map(drawn.map((row) => [row.id, row] as const));
      const renderedRowById = new Map(
        rendered.map((row) => [row.id, row] as const),
      );

      const botReactionBlockIds = new Set(
        generated.rawBlocks
          .filter(
            (block) =>
              block["type"] === "tool_call" &&
              block["personReaction"] !== undefined,
          )
          .map((block) => String(block["blockId"])),
      );

      const descriptors = projectTranscriptRows({
        messages: generated.messages,
        events: generated.events,
        activeTurnId: null,
        chatId: "chat-1",
      });
      const { classes, turns } = focusedRowClasses(
        descriptors,
        generated.messages,
        generated.events,
        null,
      );
      const classByRowId = new Map(
        descriptors.map((descriptor, index) => [
          descriptor.rowId,
          classes[index],
        ]),
      );

      const fullRows = checkFullRows({
        seed,
        rawBlocks: generated.rawBlocks,
        descriptors,
        classByRowId,
        drawnByApp,
      });
      unexplainedFull.push(...fullRows.unexplained);
      hiddenFull.push(...fullRows.hidden);
      nestedReactionSlices += fullRows.nestedReactionSlices;

      const nestedSendIds = new Set(
        generated.rawBlocks
          .filter(
            (block) =>
              block["type"] === "tool_call" &&
              block["parentBlockId"] !== undefined &&
              block["agentMessageSend"] !== undefined,
          )
          .map((block) => String(block["blockId"])),
      );
      const suppressibleToolIds = new Set(
        generated.rawBlocks
          .filter(
            (block) =>
              block["type"] === "tool_call" &&
              (String(block["blockId"]).startsWith("spawn-") ||
                String(block["blockId"]).startsWith("edit-")),
          )
          .map((block) => String(block["blockId"])),
      );

      const scanSliceContent = (
        slice: FocusedSliceModel,
        visibleIds: Set<string>,
      ): void => {
        for (const drawnId of slice.drawnIds) {
          if (nestedSendIds.has(drawnId)) facts.liftedNestedSend = true;
        }
        for (const segment of slice.segments) {
          visibleIds.add(segment.id);
          if (segment.kind === "card" && segment.block.type === "tool_call") {
            facts.promotedToolCard = true;
          }
          for (const child of segment.children) {
            visibleIds.add(child.id);
          }
        }
      };
      const scanSliceMarkers = (
        slice: FocusedSliceModel,
        isBeforeLastChunk: boolean,
      ): void => {
        if (slice.manualRungAnchorId === null) return;
        if (isBeforeLastChunk) facts.anchorOnNonLastSlice = true;
        if (
          slice.routingSettledNoticeId !== null &&
          slice.drawnIds.includes(slice.manualRungAnchorId) &&
          slice.drawnIds.includes(slice.routingSettledNoticeId)
        ) {
          facts.receiptNoticeWithAnchor = true;
        }
      };
      const scanTurn = (
        turnModel: ReadonlyMap<number, FocusedSliceModel>,
      ): void => {
        const maxChunk = Math.max(...turnModel.keys());
        const visibleIds = new Set<string>();
        for (const [chunkIndex, slice] of turnModel) {
          scanSliceContent(slice, visibleIds);
          scanSliceMarkers(slice, chunkIndex < maxChunk);
          if (
            generated.harnessId === "codex" &&
            slice.hidden &&
            slice.segments.length === 0
          ) {
            facts.hiddenCodexRetrySlice = true;
          }
        }
        for (const id of suppressibleToolIds) {
          if (!visibleIds.has(id)) facts.suppressedSpawnOrEdit = true;
        }
      };
      for (const turnModel of turns.values()) {
        if (turnModel === "unknown") continue;
        scanTurn(turnModel);
      }

      const checkDrawnSegments = (
        descriptor: TranscriptRowDescriptor,
        sliceModel: FocusedSliceModel,
      ): void => {
        // Per-row unordered set of drawn assistant segment ids.
        const drawnAppRow = drawnRowById.get(descriptor.rowId);
        if (drawnAppRow === undefined || drawnAppRow.role !== "assistant") {
          return;
        }
        // Document changes one after another are drawn as one line, so
        // they are left to the whole-against-reduced comparison.
        const documentIds = new Set(
          generated.rawBlocks
            .filter((block) => block["type"] === "artifact_operation")
            .map((block) => String(block["blockId"])),
        );
        const appSegIds = new Set(
          drawnAppRow.segments
            .map((segment) => segment.id)
            .filter((id) => !documentIds.has(id)),
        );
        const modelSegIds = new Set(
          sliceModel.drawnIds.filter((id) => !documentIds.has(id)),
        );
        const sameSize = appSegIds.size === modelSegIds.size;
        const allMatch =
          sameSize && [...appSegIds].every((id) => modelSegIds.has(id));
        if (!allMatch) {
          mismatches.push(
            `seed=${seed} row=${descriptor.rowId}: drawn segment set mismatch app=${JSON.stringify([...appSegIds])} model=${JSON.stringify([...modelSegIds])}`,
          );
        }
      };

      // Pending and decoration facts checked against rendered (pre-projection) rows.
      const checkRenderedFacts = (
        descriptor: TranscriptRowDescriptor,
        cls: string | undefined,
      ): void => {
        const renderedAppRow = renderedRowById.get(descriptor.rowId);
        if (
          renderedAppRow === undefined ||
          renderedAppRow.role !== "assistant"
        ) {
          return;
        }
        const appPendingIds = renderedAppRow.segments
          .filter(
            (segment) =>
              (segment.kind === "interview" &&
                segment.status === "streaming" &&
                !segment.forkedWithoutAnswer) ||
              (segment.kind === "approval" && segment.decision === null),
          )
          .map((segment) => segment.id);
        const appReactionIds = renderedAppRow.segments
          .filter(
            (segment) =>
              segment.kind === "tool" && botReactionBlockIds.has(segment.id),
          )
          .map((segment) => segment.id);
        if (drawnByApp.has(descriptor.rowId)) return;
        if (appPendingIds.length > 0 && cls !== "pending") {
          mismatches.push(
            `seed=${seed} row=${descriptor.rowId}: app has pending questions or approvals ${JSON.stringify(appPendingIds)} but class=${String(cls)}`,
          );
        }
        if (
          appPendingIds.length === 0 &&
          appReactionIds.length > 0 &&
          cls !== "decoration"
        ) {
          mismatches.push(
            `seed=${seed} row=${descriptor.rowId}: app has top-level bot reactions ${JSON.stringify(appReactionIds)} but class=${String(cls)}`,
          );
        }
      };

      for (const descriptor of descriptors) {
        if (descriptor.source.kind !== "assistant-slice") continue;
        const cls = classByRowId.get(descriptor.rowId);
        totalAssistantSlices += 1;
        if (drawnByApp.has(descriptor.rowId)) drawnAssistantSlices += 1;
        if (cls === "none" || cls === "decoration") hiddenAssistantSlices += 1;
        if (cls === "pending") facts.pendingInterview = true;
        if (cls === "decoration") facts.decorationOnlySlice = true;

        const turnModel = turns.get(descriptor.source.turnKey);
        if (turnModel === undefined || turnModel === "unknown") continue;
        const sliceModel = turnModel.get(descriptor.source.chunkIndex);
        if (sliceModel === undefined) continue;

        checkDrawnSegments(descriptor, sliceModel);
        checkRenderedFacts(descriptor, cls);
      }
      for (const fact of SEED_FACTS) {
        if (facts[fact]) seedCounts[fact] += 1;
      }

      const checkDrawnAgreement = (): void => {
        for (const rowId of drawnByApp) {
          const cls = classByRowId.get(rowId);
          // No peers here, so no `exchange` row is drawn.
          if (cls !== "drawn" && cls !== "full") {
            mismatches.push(
              `seed=${seed} harness=${generated.harnessId} row=${rowId}: app drew row but class=${String(cls)} blocks=${summarizeBlocks(generated.rawBlocks)}`,
            );
          }
        }

        for (const [rowId, cls] of classByRowId) {
          if (cls === "drawn" && !drawnByApp.has(rowId)) {
            mismatches.push(
              `seed=${seed} harness=${generated.harnessId} row=${rowId}: class=drawn but app did not draw it blocks=${summarizeBlocks(generated.rawBlocks)}`,
            );
          }
          if (
            (cls === "none" || cls === "decoration" || cls === "exchange") &&
            drawnByApp.has(rowId)
          ) {
            mismatches.push(
              `seed=${seed} harness=${generated.harnessId} row=${rowId}: class=${cls} but app drew it blocks=${summarizeBlocks(generated.rawBlocks)}`,
            );
          }
        }
      };
      checkDrawnAgreement();
    }

    expect(mismatches).toEqual([]);
    expect(unexplainedFull).toEqual([]);
    expect(hiddenFull).toEqual([]);
    expect(nestedReactionSlices).toBeGreaterThanOrEqual(1);
    expect(totalAssistantSlices).toBeGreaterThan(0);
    expect(drawnAssistantSlices / totalAssistantSlices).toBeGreaterThanOrEqual(
      0.2,
    );
    expect(hiddenAssistantSlices / totalAssistantSlices).toBeGreaterThanOrEqual(
      0.2,
    );
    expect(seedCounts.liftedNestedSend).toBeGreaterThanOrEqual(1);
    expect(seedCounts.promotedToolCard).toBeGreaterThanOrEqual(1);
    expect(seedCounts.anchorOnNonLastSlice).toBeGreaterThanOrEqual(1);
    expect(seedCounts.suppressedSpawnOrEdit).toBeGreaterThanOrEqual(1);
    expect(seedCounts.hiddenCodexRetrySlice).toBeGreaterThanOrEqual(1);
    expect(seedCounts.receiptNoticeWithAnchor).toBeGreaterThanOrEqual(1);
    expect(seedCounts.nestedPrefixEditOverlap).toBeGreaterThanOrEqual(10);
    expect(seedCounts.homedAcrossSteer).toBeGreaterThanOrEqual(20);
    expect(seedCounts.pendingInterview).toBeGreaterThanOrEqual(10);
    expect(seedCounts.decorationOnlySlice).toBeGreaterThanOrEqual(10);
    expect(seedCounts.codexRetryLifecycle).toBeGreaterThanOrEqual(10);
  });

  it(`draws ${TURN_COUNT} reduced generated turns as the whole ones`, () => {
    const declined: Record<string, number> = {};
    const different: string[] = [];
    for (let seed = 1; seed <= TURN_COUNT; seed += 1) {
      const { messages, events } = generateChat(seed);
      for (const { body } of focusedTurns(messages, events, null)) {
        if ("declined" in body) {
          declined[body.declined] = (declined[body.declined] ?? 0) + 1;
        }
      }
      const reduced = reduceChat(messages, events, null);
      const digests = reducedRowDigests(messages, events, null);
      if (JSON.stringify(digests.actual) !== JSON.stringify(digests.expected)) {
        different.push(`seed=${seed}: row bodies`);
      }
      for (const set of PEER_SETS) {
        const whole = drawnView(messages, events, set.peers, null);
        const copy = drawnView(
          reduced.messages,
          reduced.events,
          set.peers,
          null,
        );
        if (
          asData([copy.rows, copy.marks]) !== asData([whole.rows, whole.marks])
        ) {
          different.push(`seed=${seed}: ${set.name}`);
        }
      }
    }
    expect(different).toEqual([]);
    expect(declined).toEqual(DECLINED_TURNS);
  });

  it("keeps stamped proposals, dashboard previews and created sandboxes in the full and reduced Focused view", () => {
    const triggerProposal = (dismissed: boolean) => ({
      catalogueId: "sentry",
      scopeKey: "project:checkout-web",
      scopeLabel: "checkout-web",
      eventKind: "issue.created",
      filters: { levels: ["fatal"] },
      reason: "Private trigger reason",
      installSnapshot: { state: "connected", installKeys: ["install-1"] },
      dismissed,
    });
    const connectorProposal = (dismissed: boolean) => ({
      catalogueId: "github",
      reason: "Private connector reason",
      dismissed,
    });
    const deferredTriggerProposal = (state: "waiting" | "dismissed") => ({
      catalogueId: "sentry",
      scopeKey: "project:checkout-web",
      eventKind: "issue.created",
      filters: { levels: ["fatal"] },
      reason: "Private deferred reason",
      state,
    });
    const setupProposal = {
      versionId: "00000000-0000-4000-8000-000000000001",
      environmentId: "environment-1",
      repositories: [{ owner: "traycerai", repo: "traycer" }],
    };
    const mixedSetupProposal = {
      versionId: "00000000-0000-4000-8000-000000000002",
      environmentId: "environment-private",
      repositories: [
        { owner: "traycerai", repo: "PRIVATE-MIXED-SETUP-DETAIL" },
      ],
    };
    const dashboardChange = (more: readonly RawBlock[]) => ({
      kind: "fields",
      entries: [{ key: "action", label: "Action", value: "change" }, ...more],
    });
    const secretRequest = {
      requestId: "req-secret-setup",
      input: null,
      secret: { name: "API_TOKEN", reason: "Connect the service" },
      settlement: null,
    };
    const sandbox = {
      sandboxId: "sandbox-1",
      hostId: "host-1",
      name: "Sandbox",
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
    };
    function calls(nested: boolean) {
      const where = nested ? "nested" : "top";
      const call = (id: string, toolName: string, stamp: RawBlock) => ({
        blockId: id + "-" + where,
        type: "tool_call",
        status: "completed",
        timestamp: nested ? 57 : 51,
        toolName,
        error: null,
        parentBlockId: nested ? "proposal-child" : null,
        inputSummary: "PRIVATE-FULL-INPUT",
        inputDetail: { kind: "command", command: "PRIVATE-COMMAND" },
        progress: "PRIVATE-PROGRESS",
        ...stamp,
      });
      return [
        call("raw-trigger", "traycer_propose_trigger", {}),
        call("trigger", "traycer_propose_trigger", {
          triggerProposal: triggerProposal(nested),
        }),
        call("trigger-line", "traycer_propose_trigger", {
          connectorLine: {
            kind: "receiver",
            provider: "sentry",
            receiver: { chatId: "worker-1", name: "Sentry triage" },
          },
        }),
        call("deferred", "traycer_propose_trigger", {
          deferredTriggerProposal: deferredTriggerProposal(
            nested ? "dismissed" : "waiting",
          ),
        }),
        call("connector", "traycer_propose_connector", {
          connectorProposal: connectorProposal(!nested),
        }),
        call("setup", "Propose", { sandboxSetupProposal: setupProposal }),
        call("mixed", "Propose", {
          sandboxSetupProposal: mixedSetupProposal,
          request: {
            ...secretRequest,
            requestId: secretRequest.requestId + "-" + where,
          },
        }),
        call("raw-setup", "Propose", {}),
        call("sandbox", "CreateSandbox", { sandbox }),
        call("raw-sandbox", "CreateSandbox", { sandbox: null }),
        call("image", "image_generation", { sandbox }),
        call("raw-connector", "traycer_propose_connector", {}),
        call("dashboard", "mcp__traycer_a2a__traycer_dashboard", {
          inputDetail: dashboardChange([
            { key: "requestId", label: "Request", value: "request-1" },
            { key: "edits", label: "Edits", value: "PRIVATE-EDITS" },
          ]),
        }),
        call("raw-dashboard", "mcp__traycer_a2a__traycer_dashboard", {
          inputDetail: dashboardChange([]),
        }),
      ];
    }
    const assistant = messageSchema.parse({
      role: "assistant",
      messageId: "m-t-proposals",
      sender: agentSender("claude"),
      blocks: [
        ...calls(false),
        {
          blockId: "proposal-card",
          status: "completed",
          timestamp: 56,
          type: "subagent",
          name: "helper",
          task: "work",
          progressUpdates: [],
          result: null,
          spawnToolCallId: null,
        },
        {
          type: "subagent",
          blockId: "proposal-child",
          parentBlockId: "proposal-card",
          status: "completed",
          timestamp: 56,
          name: null,
          task: "PRIVATE-SUBAGENT-TASK",
          progressUpdates: [],
          result: null,
        },
        ...calls(true),
      ],
      startedAt: 50,
      timestamp: 70,
      turnId: "t-proposals",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: [],
    });
    const messages = [makeUserMessage("m-user-0", false, 10), assistant];
    const input: RenderedMessagesInput = {
      messages,
      events: [],
      rowContext: {},
      pendingUserMessages: [],
      withdrawnMessageId: null,
      liveAssistantMessage: null,
      activeTurn: null,
      runStatus: "idle",
      setupCardWindows: [],
      epicId: "epic-1",
      ownerId: "chat-1",
      ownerKind: "chat",
      viewTabId: "tab-1",
    };
    function renderTurn(source: RenderedMessagesInput) {
      const { result, unmount } = renderHook(() =>
        useRenderedMessages(source, DISPLAY_CONTEXT),
      );
      const drawn = projectCourierTranscript({
        exchangePeers: NO_EXCHANGE_PEERS,
        messages: result.current,
        judgingApprovalIds: new Set(),
      });
      unmount();
      const row = drawn.find((message) => message.role === "assistant");
      if (!row || row.role !== "assistant")
        throw new Error("missing proposal row");
      return row;
    }
    const expected = [
      "trigger-top",
      "trigger-line-top",
      "deferred-top",
      "connector-top",
      "setup-top",
      "mixed-top",
      "sandbox-top",
      "dashboard-top",
      "trigger-nested",
      "trigger-line-nested",
      "deferred-nested",
      "connector-nested",
      "setup-nested",
      "sandbox-nested",
      "dashboard-nested",
    ];
    const view = renderHook(
      (props: RenderedMessagesInput) =>
        useRenderedMessages(props, DISPLAY_CONTEXT),
      { initialProps: input },
    );
    function deferredState() {
      return view.result.current.flatMap((row) =>
        row.role === "assistant"
          ? row.segments.flatMap((segment) =>
              segment.kind === "tool" && segment.id === "deferred-top"
                ? [segment.deferredTriggerProposal?.state]
                : [],
            )
          : [],
      );
    }
    expect(deferredState()).toEqual(["waiting"]);
    if (assistant.role !== "assistant") throw new Error("missing assistant");
    const settled = {
      ...assistant,
      blocks: assistant.blocks.map((block) =>
        block.type === "tool_call" &&
        block.blockId === "deferred-top" &&
        block.deferredTriggerProposal !== undefined
          ? {
              ...block,
              deferredTriggerProposal: {
                ...block.deferredTriggerProposal,
                state: "disconnected" as const,
              },
            }
          : block,
      ),
    };
    view.rerender({ ...input, messages: [messages[0], settled] });
    expect(deferredState()).toEqual(["disconnected"]);
    view.unmount();
    const appRow = renderTurn(input);
    expect(appRow.segments.map((segment) => segment.id)).toEqual(expected);
    const descriptors = projectTranscriptRows({
      messages,
      events: [],
      activeTurnId: null,
      chatId: "chat-1",
    });
    const { classes, checked } = focusedRowClasses(
      descriptors,
      messages,
      [],
      null,
    );
    expect(BOTS_VIEW_RULE_VERSION).toBe(17);
    expect(
      classes[
        descriptors.findIndex((descriptor) => descriptor.rowId === appRow.id)
      ],
    ).toBe("drawn");
    const turnKey = "t-proposals";
    const turn = checked.get(turnKey);
    if (!turn || turn === "unknown")
      throw new Error("unclassified proposal turn");
    expect(turn.models.get(0)?.drawnIds).toEqual(expected);
    const reduced = focusedTurnBody({ ...turn, turnKey, live: false });
    if ("declined" in reduced) throw new Error(reduced.declined);
    expect(reduced.slices.get(0)?.partIds).toEqual(expected);
    const copied = renderTurn({
      ...input,
      messages: reduced.records.map((record) => messageSchema.parse(record)),
    });
    expect(copied.segments.map((segment) => segment.id)).toEqual(expected);
    for (const row of [appRow, copied]) {
      expect(row.segments.map(courierSegmentTime)).toEqual([
        51,
        51,
        51,
        51,
        51,
        null,
        51,
        51,
        57,
        57,
        57,
        57,
        null,
        null,
        57,
      ]);
      for (const parentId of [null, "proposal-child"]) {
        const where = parentId === null ? "top" : "nested";
        expect(row.segments).toContainEqual(
          expect.objectContaining({
            id: "setup-" + where,
            parentId,
            sandboxSetupProposal: setupProposal,
          }),
        );
        expect(row.segments).toContainEqual(
          expect.objectContaining({
            id: "sandbox-" + where,
            parentId,
            sandbox,
          }),
        );
      }
      const mixed = row.segments.find((segment) => segment.id === "mixed-top");
      if (!mixed) throw new Error("missing top mixed secret request");
      expect(mixed).toEqual(
        expect.objectContaining({
          parentId: null,
          request: { ...secretRequest, requestId: "req-secret-setup-top" },
        }),
      );
      expect(mixed).not.toHaveProperty("sandboxSetupProposal");
    }
    const serialized = JSON.stringify(reduced.records);
    expect(serialized).not.toContain("PRIVATE-");
    expect(serialized).not.toContain("Private connector reason");
    expect(serialized).not.toContain("Private trigger reason");
    expect(serialized).not.toContain("Private deferred reason");
  });

  it("homes a nested send across a steer onto part 0 in both the GUI and focusedRowClasses", () => {
    const steerUser = makeUserMessage("m-fixed-steer", true, 60);
    const assistant = messageSchema.parse({
      role: "assistant",
      messageId: "m-t-fixed-home",
      sender: agentSender("claude"),
      blocks: [
        {
          blockId: "card-fixed",
          status: "completed",
          timestamp: 55,
          type: "subagent",
          name: "helper",
          task: "work",
          progressUpdates: [],
          result: null,
          spawnToolCallId: null,
        },
        {
          blockId: "steer-fixed",
          status: "completed",
          timestamp: 60,
          type: "steer",
          queueItemId: "q-fixed",
          messageId: "m-fixed-steer",
          content: PLAIN_DOC,
          mode: "safe_point",
          sender: agentSender("claude"),
        },
        {
          blockId: "send-homed",
          status: "completed",
          timestamp: 70,
          type: "tool_call",
          toolName: "traycer_send_message",
          error: null,
          parentBlockId: "card-fixed",
          agentMessageSend: {
            receiverAgentId: "person",
            message: "homed reply",
            responseId: null,
            expectReply: false,
          },
        },
      ],
      startedAt: 50,
      timestamp: 80,
      turnId: "t-fixed-home",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: [],
    });
    const messages = [
      makeUserMessage("m-user-0", false, 10),
      steerUser,
      assistant,
    ];

    const input: RenderedMessagesInput = {
      messages,
      events: [],
      rowContext: {},
      pendingUserMessages: [],
      withdrawnMessageId: null,
      liveAssistantMessage: null,
      activeTurn: null,
      runStatus: "idle",
      setupCardWindows: [],
      epicId: "epic-1",
      ownerId: "chat-1",
      ownerKind: "chat",
      viewTabId: "tab-1",
    };
    const { result, unmount } = renderHook(() =>
      useRenderedMessages(input, DISPLAY_CONTEXT),
    );
    const drawn = projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      messages: result.current,
      judgingApprovalIds: new Set(),
    });
    unmount();

    const part0App = drawn.find(
      (row) => row.id === "assistant:t-fixed-home:part:0",
    );
    expect(part0App).toBeDefined();
    expect(part0App?.segments.map((segment) => segment.id)).toEqual([
      "send-homed",
    ]);
    expect(
      drawn.some((row) => row.id === "assistant:t-fixed-home:part:1"),
    ).toBe(false);

    const descriptors = projectTranscriptRows({
      messages,
      events: [],
      activeTurnId: null,
      chatId: "chat-1",
    });
    const { classes, turns } = focusedRowClasses(
      descriptors,
      messages,
      [],
      null,
    );
    const classById = new Map(
      descriptors.map((descriptor, index) => [
        descriptor.rowId,
        classes[index],
      ]),
    );
    expect(classById.get("assistant:t-fixed-home:part:0")).toBe("drawn");
    expect(classById.get("assistant:t-fixed-home:part:1")).toBe("none");
    const turnModel = turns.get("t-fixed-home");
    if (turnModel === undefined || turnModel === "unknown") {
      throw new Error("expected slice models for t-fixed-home");
    }
    expect(turnModel.get(0)?.drawnIds).toEqual(["send-homed"]);
    expect(turnModel.get(1)?.drawnIds).toEqual([]);
  });

  it("keeps the card the host wrote for a changed skill, and one a subagent made lifted out of its card, in order in both the GUI's line and focusedRowClasses", () => {
    const stamp = (operation: "update" | "delete", skillId: string) => ({
      operation,
      environmentId: "env-1",
      skillId,
      version: `${skillId}-v2`,
      name: skillId,
      waiting: false,
    });
    const assistant = messageSchema.parse({
      role: "assistant",
      messageId: "m-t-skill",
      sender: agentSender("claude"),
      blocks: [
        {
          blockId: "prose",
          status: "completed",
          timestamp: 51,
          type: "text",
          text: "agent prose",
          providerNotice: null,
        },
        {
          blockId: "skill-top",
          status: "completed",
          timestamp: 52,
          type: "tool_call",
          toolName: "traycer_save_skill",
          error: null,
          skillChange: stamp("update", "notes"),
        },
        {
          blockId: "card-skill",
          status: "completed",
          timestamp: 53,
          type: "subagent",
          name: "helper",
          task: "work",
          progressUpdates: [],
          result: null,
          spawnToolCallId: null,
        },
        {
          blockId: "skill-nested",
          status: "completed",
          timestamp: 54,
          type: "tool_call",
          toolName: "traycer_delete_skill",
          error: null,
          parentBlockId: "card-skill",
          skillChange: stamp("delete", "drafts"),
        },
        {
          blockId: "nested-prose",
          status: "completed",
          timestamp: 55,
          type: "text",
          text: "subagent prose",
          providerNotice: null,
          parentBlockId: "card-skill",
        },
      ],
      startedAt: 50,
      timestamp: 60,
      turnId: "t-skill",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: [],
    });
    const messages = [makeUserMessage("m-user-0", false, 10), assistant];

    const input: RenderedMessagesInput = {
      messages,
      events: [],
      rowContext: {},
      pendingUserMessages: [],
      withdrawnMessageId: null,
      liveAssistantMessage: null,
      activeTurn: null,
      runStatus: "idle",
      setupCardWindows: [],
      epicId: "epic-1",
      ownerId: "chat-1",
      ownerKind: "chat",
      viewTabId: "tab-1",
    };
    const { result, unmount } = renderHook(() =>
      useRenderedMessages(input, DISPLAY_CONTEXT),
    );
    const drawn = projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      messages: result.current,
      judgingApprovalIds: new Set(),
    });
    unmount();

    const appRow = drawn.find((row) => row.role === "assistant");
    // The app draws the two as one line, on the first card's segment.
    expect(
      appRow?.segments.map((segment) =>
        courierSkillChangesOf(segment)?.map(({ skillId }) => skillId),
      ),
    ).toEqual([["notes", "drafts"]]);

    const descriptors = projectTranscriptRows({
      messages,
      events: [],
      activeTurnId: null,
      chatId: "chat-1",
    });
    const { classes, turns } = focusedRowClasses(
      descriptors,
      messages,
      [],
      null,
    );
    const classById = new Map(
      descriptors.map((descriptor, index) => [
        descriptor.rowId,
        classes[index],
      ]),
    );
    expect(classById.get(appRow?.id ?? "")).toBe("drawn");
    const turnModel = turns.get("t-skill");
    if (turnModel === undefined || turnModel === "unknown") {
      throw new Error("expected slice models for t-skill");
    }
    expect(turnModel.get(0)?.drawnIds).toEqual(["skill-top", "skill-nested"]);
  });

  const running = ["setup.running", "repo-a"] as const;
  const failed = ["setup.failed", "repo-a"] as const;
  const succeeded = ["setup.succeeded", "repo-a"] as const;
  const cancelled = ["setup.cancelled", "repo-a"] as const;
  const missing = ["worktree.missing", "repo-a"] as const;

  it.each<
    readonly [
      string,
      ReadonlyArray<readonly [string, string]>,
      ReadonlyArray<"drawn" | "pending" | "none">,
    ]
  >([
    ["running", [running], ["pending"]],
    ["failed", [running, failed], ["drawn"]],
    ["failed then retried", [running, failed, running], ["drawn"]],
    [
      "failed, retried, failed again",
      [running, failed, running, failed],
      ["drawn"],
    ],
    [
      "failed, retried, then succeeded",
      [running, failed, running, succeeded],
      ["none"],
    ],
    ["failed then cancelled", [running, failed, cancelled], ["none"]],
    [
      "failed, cancelled, then run again",
      [running, failed, cancelled, running],
      ["pending"],
    ],
    [
      "one repository retried to success and another on its first run",
      [running, ["setup.running", "repo-b"], failed, running, succeeded],
      ["pending"],
    ],
    ["succeeded", [running, succeeded], ["none"]],
    [
      "one repository failed and another running",
      [running, ["setup.running", "repo-b"], failed],
      ["drawn"],
    ],
    ["failed then closed", [running, failed, missing], ["none"]],
    [
      "failed, retried, then closed",
      [running, failed, running, missing],
      ["none"],
    ],
    [
      "failed, closed, then a new window",
      [running, failed, missing, running],
      ["none", "pending"],
    ],
  ])(
    "draws a setup row exactly when its class is drawn: %s",
    (_name, steps, expected) => {
      const messages = [makeUserMessage("m-user-0", false, 10)];
      const events = steps.map(([type, workspacePath], index): ChatEvent => ({
        ...makeEvent(`e-setup-${index}`, type, "t-setup", 20 + index),
        turnId: null,
        metadata: { workspacePath },
      }));
      const input: RenderedMessagesInput = {
        messages,
        events,
        rowContext: {},
        pendingUserMessages: [],
        withdrawnMessageId: null,
        liveAssistantMessage: null,
        activeTurn: null,
        runStatus: "idle",
        setupCardWindows: [],
        epicId: "epic-1",
        ownerId: "chat-1",
        ownerKind: "chat",
        viewTabId: "tab-1",
      };
      const { result, unmount } = renderHook(() =>
        useRenderedMessages(input, DISPLAY_CONTEXT),
      );
      const rendered = result.current;
      unmount();
      const drawnByApp = new Set(
        projectCourierTranscript({
          exchangePeers: NO_EXCHANGE_PEERS,
          messages: rendered,
          judgingApprovalIds: new Set(),
        }).map((row) => row.id),
      );

      const descriptors = projectTranscriptRows({
        messages,
        events,
        activeTurnId: null,
        chatId: "chat-1",
      });
      const { classes } = focusedRowClasses(
        descriptors,
        messages,
        events,
        null,
      );
      const setupRows = descriptors.flatMap((descriptor, index) =>
        descriptor.source.kind === "setup-card"
          ? [{ rowId: descriptor.rowId, rowClass: classes[index] }]
          : [],
      );

      expect(setupRows.map((row) => row.rowClass)).toEqual(expected);
      expect(rendered.map((row) => row.id)).toEqual(
        expect.arrayContaining(setupRows.map((row) => row.rowId)),
      );
      expect(setupRows.map((row) => drawnByApp.has(row.rowId))).toEqual(
        expected.map((rowClass) => rowClass === "drawn"),
      );
    },
  );
});
