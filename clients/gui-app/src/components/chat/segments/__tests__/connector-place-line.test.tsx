import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectorLine } from "@traycer/protocol/persistence/epic/outside-conversation";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { ConnectorPlaceLine } from "@/components/chat/segments/connector-place-line";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  courierPlaceOf,
  type CourierPlace,
} from "@/components/courier/courier-places";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  OUTSIDE_BOT_ID,
  OUTSIDE_EPIC_ID,
  renderInBotChat,
} from "./outside-bot-test-support";

afterEach(() => {
  cleanup();
  coolAllEpics();
  useBotSettingsDialogStore.setState({ target: null, pendingUsage: null });
});

const LINE: CourierPlace = {
  kind: "place",
  provider: "slack",
  place: { id: "C-alerts", name: "#sentry-alerts", kind: "public" },
  thread: null,
  threadTitle: null,
  level: "everything",
  receiver: { chatId: "worker-1", name: "Sentry triage" },
};

describe("ConnectorPlaceLine", () => {
  it.each([
    { what: "a channel", line: LINE, words: "#sentry-alerts → Sentry triage" },
    {
      what: "a thread",
      line: {
        ...LINE,
        thread: "thread-1",
        threadTitle: "Checkout is failing",
      },
      words: "“Checkout is failing” in #sentry-alerts → Sentry triage",
    },
    {
      what: "a thread whose first message is empty",
      line: { ...LINE, thread: "thread-1", threadTitle: "" },
      words: "A thread in #sentry-alerts → Sentry triage",
    },
    {
      what: "a channel named in lower case",
      line: { ...LINE, place: { ...LINE.place, name: "ops team" } },
      words: "ops team → Sentry triage",
    },
    {
      what: "a private channel without a name",
      line: {
        ...LINE,
        place: { ...LINE.place, name: "", kind: "private" as const },
      },
      words: "A private channel → Sentry triage",
    },
    {
      what: "a worker without a name",
      line: { ...LINE, receiver: { chatId: "worker-1", name: "" } },
      words: "#sentry-alerts → Untitled worker",
    },
    {
      what: "a Telegram group",
      line: {
        ...LINE,
        provider: "telegram",
        place: { id: "-1001", name: "Launch team", kind: "group" as const },
      },
      words: "Launch team › Sentry triage",
    },
    {
      what: "a channel the bot reads all of itself",
      line: { ...LINE, provider: "discord", receiver: null },
      words: "Mentions, all of #sentry-alerts",
    },
  ])("names $what and who hears it", ({ line, words }) => {
    renderInBotChat(<ConnectorPlaceLine line={line} />);

    expect(screen.getByRole("button").textContent).toBe(words);
  });

  it("opens the bot's channels when pressed", () => {
    renderInBotChat(<ConnectorPlaceLine line={LINE} />);

    fireEvent.click(screen.getByRole("button"));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: OUTSIDE_EPIC_ID,
      botChatId: OUTSIDE_BOT_ID,
      initialTab: "channels",
      listening: "slack",
    });
  });

  it("is a plain line for a service this app does not know", () => {
    renderInBotChat(
      <ConnectorPlaceLine line={{ ...LINE, provider: "matrix" }} />,
    );

    expect(screen.getByText("Sentry triage", { exact: false })).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("a call that set a place, in the bot's conversation", () => {
  function drawnPlaces(line: ConnectorLine) {
    return projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      judgingApprovalIds: new Set(),
      messages: [
        {
          ...makeMessageAt(1, "assistant", 1),
          segments: [
            {
              ...personSend("place-1", "", 1),
              toolName: "traycer_listen",
              agentMessageSend: null,
              connectorLine: line,
            },
          ],
        },
      ],
    }).flatMap((row) => row.segments.map(courierPlaceOf));
  }

  it("draws the line for a place a worker or a thread got", () => {
    expect(drawnPlaces(LINE)).toEqual([LINE]);
  });

  it("draws the line for a Discord channel the bot reads all of itself", () => {
    const line = { ...LINE, provider: "discord", receiver: null };

    expect(drawnPlaces(line)).toEqual([line]);
  });

  it.each([
    { where: "in Slack", over: {} },
    {
      where: "in Discord, by its mentions alone",
      over: { provider: "discord", level: "mentions" as const },
    },
  ])("draws nothing for a place the bot hears itself $where", ({ over }) => {
    expect(drawnPlaces({ ...LINE, ...over, receiver: null })).toEqual([]);
  });
});
