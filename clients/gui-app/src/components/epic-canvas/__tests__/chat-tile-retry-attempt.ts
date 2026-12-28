import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, it } from "vitest";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS } from "@/stores/chats/queue-edit-custody";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { HOST_ID } from "./chat-tile-evicted-send-mock-state";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  acceptMessage,
  mountOnItsHost,
  putInComposer,
  sendFramesOf,
  streams,
  textInContent,
} from "./chat-tile-evicted-send-support";
import {
  openWindowedSnapshot,
  replyToCheck,
  type ChatStream,
  type SendFrame,
} from "./chat-tile-reconnect-settle-support";

const events = [
  "ack",
  "proof",
  "unknown",
  "idle",
  "snapshot",
  "reconnect",
  "reload",
  "timeout",
  "Edit",
  "Remove",
  "Send again",
] as const;
type Event = (typeof events)[number];
const held = { row: 0, draft: 0, sentB: 0 };
const uncertain = { row: 1, draft: 0, sentB: 0 };
const done = { row: 0, draft: 0, sentB: 1 };
const edited = { row: 0, draft: 1, sentB: 1 };
type Result = typeof held;
function row(base: Result, changes: Partial<Record<Event, Result>>) {
  return events.map((event) => ({ event, expected: changes[event] ?? base }));
}
const lost = { reconnect: uncertain, reload: uncertain, timeout: uncertain };
const table = {
  sending: row(held, { proof: done, ...lost }),
  acked: row(held, {
    proof: done,
    idle: uncertain,
    snapshot: uncertain,
    ...lost,
  }),
  proven: row(done, {}),
  uncertain: row(uncertain, {
    proof: done,
    Edit: edited,
    Remove: done,
    "Send again": held,
  }),
  // Late delivery retracts the untouched prompt restored by Edit.
  edited: row(edited, { proof: done }),
  removed: row(done, {}),
};
type Stage = keyof typeof table;

async function mount() {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  stream.sendCheckProtocolSupported = true;
  return stream;
}

export function enter(text: string) {
  putInComposer(text);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
}

export function reconnect(
  stream: ChatStream,
  status: "accepted" | "changed" | "unknown",
) {
  const start = stream.sent.length;
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  openWindowedSnapshot(stream);
  const check = stream.sent
    .slice(start)
    .find((frame) => frame.kind === "checkSend");
  if (check) act(() => replyToCheck(stream, check, status));
  return check;
}

function ack(stream: ChatStream, first: SendFrame) {
  act(() =>
    stream.callbacks.onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId: first.epicId,
      chatId: first.chatId,
      clientActionId: first.clientActionId,
      action: "send",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    }),
  );
}

function press(name: string) {
  const button = screen.queryByText(name, { selector: "button" });
  if (button) fireEvent.click(button);
}

export function idle(stream: ChatStream, first: SendFrame) {
  act(() =>
    stream.callbacks.onTurnStateChanged({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: first.epicId,
      chatId: first.chatId,
      runStatus: "idle",
      activeTurn: null,
      turnInProgress: false,
      sendWouldQueue: false,
    }),
  );
}

export async function startRetry(stage: Stage, origin: "connected" | "parked") {
  const stream = await mount();
  if (origin === "parked")
    act(() =>
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
  enter(FIRST_TEXT);
  if (origin === "parked") {
    await screen.findByText("Sends when reconnected");
    expect(sendFramesOf(stream)).toHaveLength(0);
    openWindowedSnapshot(stream);
  }
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
  const first = sendFramesOf(stream)[0];
  const check = reconnect(stream, "unknown");
  if (!check) throw new Error("Expected a check on reconnect");
  fireEvent.click(
    await screen.findByText("Send again", { selector: "button" }),
  );
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
  if (stage !== "sending") ack(stream, first);
  if (stage === "proven") acceptMessage(stream, first);
  if (stage === "uncertain" || stage === "edited" || stage === "removed") {
    idle(stream, first);
    await screen.findByText("Send again", { selector: "button" });
    await advanceLegendListTime(0);
    if (stage === "edited") press("Edit");
    if (stage === "removed") press("Remove");
  }
  await settleLegendList();
  return { stream, first, check };
}

export async function reload() {
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
  await settleLegendList();
  cleanup();
  __getChatSessionRegistryForTests().disposeAll();
  streams.length = 0;
  // Clear both in-memory projections, keeping only the bytes a new window gets.
  const saved = Object.keys(localStorage).map(
    (key) => [key, localStorage.getItem(key)] as const,
  );
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState());
  localStorage.clear();
  for (const [key, value] of saved)
    if (value !== null) localStorage.setItem(key, value);
  await useComposerDraftStore.persist.rehydrate();
  await useUnsentMessageStore.persist.rehydrate();
  const stream = await mount();
  reconnect(stream, "unknown");
  return stream;
}

// Reopening the tile is more expensive. Run those two columns separately
// so that each file stays within the test budget.
export function runRetryCases(
  group: Stage | "reload" | "reconnect" | { parked: Event },
) {
  const origin = typeof group === "object" ? "parked" : "connected";
  installDeliveryFixture();
  const stages = Object.keys(table) as Stage[];
  const cases = stages.flatMap((stage) =>
    table[stage]
      .filter(({ event }) =>
        typeof group === "object"
          ? event === group.parked
          : (event === "reload" || event === "reconnect" ? event : stage) ===
            group,
      )
      .map((entry) => ({ ...entry, stage })),
  );
  it.each(cases)(
    origin + " $stage → $event leaves one owner and orders the next send",
    async ({ stage, event, expected }) => {
      const { stream, first, check } = await startRetry(stage, origin);
      const actions = {
        ack: () => ack(stream, first),
        proof: () => acceptMessage(stream, first),
        // A late reply to the earlier check must not change a later attempt.
        unknown: () => act(() => replyToCheck(stream, check, "unknown")),
        idle: () => idle(stream, first),
        snapshot: () => openWindowedSnapshot(stream),
        reconnect: () => reconnect(stream, "unknown"),
        timeout: () =>
          advanceLegendListTime(UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS),
        Edit: () => press("Edit"),
        Remove: () => press("Remove"),
        "Send again": () => press("Send again"),
      };
      let live = stream;
      if (event === "reload") live = await reload();
      else await actions[event]();
      await settleLegendList();
      const state = __getChatSessionRegistryForTests()
        .peek(CHAT_ADDRESS.epicId, CHAT_ADDRESS.chatId, HOST_ID)
        ?.store.getState();
      expect(state?.failedSendRestoration).toBeNull();
      const row = screen
        .queryAllByText("Send again", { selector: "button" })
        .filter((button) => !button.hasAttribute("disabled")).length;
      const draft =
        textInContent(readComposerDraftSnapshot(CHAT_ADDRESS).content).split(
          FIRST_TEXT,
        ).length - 1;
      // Submit through the mounted tile. A blocked B must really park and
      // a free one must reach the writer, even on a newly mounted session.
      enter(SECOND_TEXT);
      await settleLegendList();
      const wire = sendFramesOf(live).map((frame) =>
        textInContent(frame.content),
      );
      const manual = stage === "uncertain" && event === "Send again";
      expect({
        row,
        draft,
        sentB: wire.filter((text) => text === SECOND_TEXT).length,
        parked: screen.queryAllByText("Sends after the message above.").length,
        sentA: wire.filter((text) => text === FIRST_TEXT).length,
      }).toEqual({
        ...expected,
        parked: 1 - expected.sentB,
        sentA: event === "reload" ? 0 : 2 + Number(manual),
      });
    },
  );
}

export function setupFails(stream: ChatStream, first: SendFrame) {
  act(() =>
    stream.callbacks.onEventAppended({
      kind: "eventAppended",
      hasBinaryPayload: false,
      epicId: first.epicId,
      chatId: first.chatId,
      event: {
        eventId: "setup-retry",
        type: "setup.failed",
        timestamp: 5,
        clientActionId: null,
        actor: null,
        message: null,
        turnId: null,
        messageId: first.messageId,
        queueItemId: null,
        approvalId: null,
        blockId: null,
        severity: "error",
        metadata: { workspacePath: "/repo", setupExitCode: 2 },
      },
    }),
  );
}
