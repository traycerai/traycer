import "../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { CourierConnectorLine } from "@/components/courier/courier-connector-line";
import type { DrawnConnectorLine } from "@/components/courier/courier-connector-lines";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";

const SESSION: TriggerProposalSession = {
  bot: {
    taskId: "task-1",
    botOwnerKey: "owner-1",
    botChatId: "bot-chat-1",
  },
  hostId: "host-1",
  canEdit: true,
  connecting: false,
  connect: () => undefined,
  confirmation: () => null,
};

const WATCHING: DrawnConnectorLine = {
  kind: "watching",
  provider: "sentry",
  bindingId: "binding-1",
  line: "Watching new issues in Sentry",
};

const RECEIVER: DrawnConnectorLine = {
  kind: "receiver",
  provider: "sentry",
  receiver: "Sentry triage",
};

function draw(
  line: DrawnConnectorLine,
  session: TriggerProposalSession | null,
): void {
  render(
    <TriggerProposalContext.Provider value={session}>
      <CourierConnectorLine segmentId="segment-1" line={line} />
    </TriggerProposalContext.Provider>,
  );
}

afterEach(() => {
  cleanup();
  closeBotSettings();
});

describe("the line about a trigger", () => {
  it.each([
    {
      line: WATCHING,
      words: "Watching new issues in Sentry",
      opensOn: { kind: "trigger", bindingId: "binding-1" },
    },
    { line: RECEIVER, words: "Sentry › Sentry triage", opensOn: null },
  ])(
    "says “$words” and opens the bot's triggers where it points",
    ({ line, words, opensOn }) => {
      draw(line, SESSION);

      const button = screen.getByRole("button", { name: words });
      fireEvent.click(button);

      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: "task-1",
        botChatId: "bot-chat-1",
        view: "settings",
        initialTab: "triggers",
        triggersOn: opensOn,
        opener: button,
      });
    },
  );

  it("is only its words where there is no bot to open", () => {
    draw(WATCHING, null);

    expect(screen.getByText("Watching new issues in Sentry")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
