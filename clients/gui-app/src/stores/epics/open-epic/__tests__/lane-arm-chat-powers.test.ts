/**
 * A chat's powers while the task's chats are updated, read from a real store
 * fed through the status apply path: `chatMigrationResult` frames and chat
 * records in, {@link chatPowersIn} out.
 */
import { describe, expect, it } from "vitest";
import type {
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import type { EpicStatusTransitionFrame } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { ChatPowers } from "@/lib/bots-in-tasks/chat-powers";
import { chatPowersIn } from "@/lib/bots-in-tasks/use-chat-powers";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import { openLaneRig, type LaneRig } from "../test-support/lane-arm-rig";

type ChatMigrationResultFrame = Extract<
  EpicStatusTransitionFrame,
  { readonly kind: "chatMigrationResult" }
>;

type KindedRecord = ChatRecordSummaryV17 &
  Pick<ChatRecordSummaryV110, "chatKind">;

const HOST = "host-of-the-lane";
const OWNER = "owner-1";
const OLD_CHAT = "chat-old";
const NEW_CHAT = "chat-new";

function result(
  overrides: Partial<ChatMigrationResultFrame>,
): ChatMigrationResultFrame {
  return {
    kind: "chatMigrationResult",
    authorityEpoch: "epoch-1",
    generation: "generation-1",
    seq: 1,
    runId: 1,
    quiet: false,
    outcome: "done",
    reason: null,
    kindlessAreUpdating: false,
    exemptChatIds: [],
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
    hasBinaryPayload: false,
    ...overrides,
  };
}

function named(chatId: string) {
  return { ownerUserId: OWNER, chatId };
}

/** A top-level chat of the lane's host, with no stated kind. */
function kindless(chatId: string): KindedRecord {
  return {
    chatId,
    ownerUserId: OWNER,
    originHostId: HOST,
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
  };
}

async function openWindow(): Promise<LaneRig> {
  const rig = openLaneRig({ unaries: absentLaneUnaries() });
  rig.openLaneSockets();
  rig.deliverChatMigrationSnapshot("epoch-1", "generation-1");
  rig.deliverStateSnapshot("epoch-1", "cold", 1);
  await rig.handle.flush();
  return rig;
}

async function holdRecords(
  rig: LaneRig,
  records: ReadonlyArray<KindedRecord>,
): Promise<void> {
  rig.handle.store.getState().applyChatRecords(records, null);
  await rig.handle.flush();
}

async function deliver(
  rig: LaneRig,
  frame: ChatMigrationResultFrame,
): Promise<void> {
  rig.deliverStatusTransition(frame);
  await rig.handle.flush();
}

function powersOf(rig: LaneRig, chatId: string): ChatPowers {
  // The lane's host, and the host the chat is read on, are one here.
  return chatPowersIn(
    rig.handle.store.getState(),
    { chatId, hostId: HOST },
    HOST,
    {
      createdHere: false,
      hostRunsOlder: false,
      laneHostRunsOlder: false,
    },
  );
}

describe("a chat's powers through the status apply path", () => {
  it("a chat the result names takes that reason before its record arrives and after", async () => {
    const rig = await openWindow();
    await deliver(
      rig,
      result({
        uncheckedChatIds: [
          { ...named(OLD_CHAT), reason: "no-evidence" as const },
        ],
      }),
    );
    expect(powersOf(rig, OLD_CHAT)).toBe("unchecked");

    await holdRecords(rig, [kindless(OLD_CHAT)]);

    expect(powersOf(rig, OLD_CHAT)).toBe("unchecked");
  });

  it("one run holds its kind-less chats from its start to its finish, and its finish leaves each with what it found", async () => {
    const rig = await openWindow();
    await holdRecords(rig, [
      kindless("chat-labelled"),
      kindless("chat-unchecked"),
      kindless("chat-set-aside"),
      kindless("chat-left"),
    ]);
    expect(powersOf(rig, "chat-left")).toBe("unknown");

    await deliver(
      rig,
      result({
        seq: 1,
        runId: 7,
        outcome: "updating",
        kindlessAreUpdating: true,
      }),
    );
    expect(
      ["chat-labelled", "chat-unchecked", "chat-set-aside", "chat-left"].map(
        (chatId) => powersOf(rig, chatId),
      ),
    ).toEqual(["updating", "updating", "updating", "updating"]);

    await holdRecords(rig, [
      { ...kindless("chat-labelled"), chatKind: "bot", revision: 2 },
      kindless("chat-unchecked"),
      kindless("chat-set-aside"),
      kindless("chat-left"),
    ]);
    await deliver(
      rig,
      result({
        seq: 2,
        runId: 7,
        uncheckedChatIds: [
          { ...named("chat-unchecked"), reason: "no-evidence" as const },
        ],
        setAsideChatIds: [named("chat-set-aside")],
        counts: { labelled: 1, unchecked: 1, setAside: 1, waiting: 0 },
      }),
    );

    expect(
      ["chat-labelled", "chat-unchecked", "chat-set-aside", "chat-left"].map(
        (chatId) => powersOf(rig, chatId),
      ),
    ).toEqual(["full", "unchecked", "set-aside", "updating"]);

    // A frame of the run's start that arrives late brings nothing back.
    await deliver(
      rig,
      result({
        seq: 1,
        runId: 7,
        outcome: "updating",
        kindlessAreUpdating: true,
      }),
    );
    expect(powersOf(rig, "chat-left")).toBe("updating");
  });

  it("a run that ends without finishing leaves its kind-less chat could-not-be-checked with the state sent after it", async () => {
    const rig = await openWindow();
    await holdRecords(rig, [kindless(OLD_CHAT)]);
    await deliver(
      rig,
      result({ seq: 1, outcome: "updating", kindlessAreUpdating: true }),
    );
    expect(powersOf(rig, OLD_CHAT)).toBe("updating");

    await deliver(
      rig,
      result({ seq: 2, outcome: "could-not-finish", reason: "storage" }),
    );

    expect(powersOf(rig, OLD_CHAT)).toBe("unchecked");
  });

  it("a status snapshot leaves a kind-less chat unknown until its restatement sets its reason again", async () => {
    const rig = await openWindow();
    await holdRecords(rig, [kindless(OLD_CHAT)]);
    const held = result({ seq: 3, setAsideChatIds: [named(OLD_CHAT)] });
    await deliver(rig, held);
    expect(powersOf(rig, OLD_CHAT)).toBe("set-aside");

    rig.deliverChatMigrationSnapshot("epoch-1", "generation-1");
    await rig.handle.flush();
    expect(powersOf(rig, OLD_CHAT)).toBe("unknown");

    await deliver(rig, held);
    expect(powersOf(rig, OLD_CHAT)).toBe("set-aside");
  });

  it("a chat made while the chats are held is exempt in the window that made it and in one already open, whichever of its record and exemption arrives first", async () => {
    const creating = await openWindow();
    const other = await openWindow();
    const heldFrame = result({
      seq: 1,
      outcome: "waiting-for-next-open",
      kindlessAreUpdating: true,
    });
    const exempting = result({
      seq: 2,
      outcome: "waiting-for-next-open",
      kindlessAreUpdating: true,
      exemptChatIds: [named(NEW_CHAT)],
    });
    for (const window of [creating, other]) {
      await holdRecords(window, [kindless(OLD_CHAT)]);
      await deliver(window, heldFrame);
    }

    // The creating window has the record before the restatement.
    await holdRecords(creating, [kindless(OLD_CHAT), kindless(NEW_CHAT)]);
    expect(powersOf(creating, NEW_CHAT)).toBe("updating");
    await deliver(creating, exempting);

    // The other window has the restatement before the record.
    await deliver(other, exempting);
    await holdRecords(other, [kindless(OLD_CHAT), kindless(NEW_CHAT)]);

    for (const window of [creating, other]) {
      expect(powersOf(window, NEW_CHAT)).toBe("full");
      expect(powersOf(window, OLD_CHAT)).toBe("updating");
    }
  });
});
