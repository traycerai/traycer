import "../../../../__tests__/test-browser-apis";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SendToButton } from "@/components/task-bots/send-to-button";
import type { Recipient } from "@/components/task-bots/recipients";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";

const EPIC_ID = "epic-1";

function recipient(
  chatId: string,
  title: string,
  kind: Recipient["kind"],
): Recipient {
  return {
    chatId,
    kind,
    title,
    appearance: null,
    canReceive: true,
  };
}

const botA = recipient("bot-a", "A", "bot");
const threadA = recipient("thread-a", "A thread", "thread");
const botB = recipient("bot-b", "B", "bot");
const threadB = recipient("thread-b", "B thread", "thread");

afterEach(cleanup);

describe("Send to bot order", () => {
  it("orders menu bot and thread blocks while keeping the button's given recipient", async () => {
    render(
      <OrganizationBotOrderFixture
        botOrders={[
          { taskId: EPIC_ID, version: "0", entries: ["me:bot-b", "me:bot-a"] },
        ]}
      >
        <TooltipProvider delayDuration={0}>
          <SendToButton
            epicId={EPIC_ID}
            recipients={[botA, threadA, botB, threadB]}
            sendTo={botA}
            verb="Send to"
            onSend={() => undefined}
            onNewBot={null}
            variant="outline"
            disabled={false}
            pending={false}
            onMenuOpenChange={null}
            onMenuClosed={null}
            menuContainer={null}
          />
        </TooltipProvider>
      </OrganizationBotOrderFixture>,
    );

    expect(screen.getByRole("button", { name: /Send to A$/ })).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Choose who to send to" }),
    );

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["B", "B thread", "A", "A thread"]);
  });
});
