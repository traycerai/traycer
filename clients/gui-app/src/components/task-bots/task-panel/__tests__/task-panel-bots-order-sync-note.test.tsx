import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import {
  EPIC_ID,
  bot,
  cleanupBotsListAfterEach,
  mountBotsList,
  resetBotsListBeforeEach,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";

function mountPending(
  scope: string,
  status: OrganizationView["pending"][number]["status"],
  authenticationRequired: boolean,
): void {
  const { view, panelTree } = mountBotsList([bot("bot-a", 1)]);
  view.rerender(
    <OrganizationBotOrderFixture
      botOrders={[]}
      pending={[{ commandIds: ["c"], scope, status }]}
      authenticationRequired={authenticationRequired}
    >
      {panelTree("visible")}
    </OrganizationBotOrderFixture>,
  );
}

beforeEach(resetBotsListBeforeEach);
afterEach(cleanupBotsListAfterEach);

describe("task panel Bots order sync note", () => {
  it("shows retrying under Bots", () => {
    mountPending(`botOrder:${EPIC_ID}`, "retrying", false);
    const heading = screen.getByText("Bots", { exact: true });
    const note = screen.getByText("Waiting to sync");
    expect(
      heading.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("asks for sign-in when authentication is required", () => {
    mountPending(`botOrder:${EPIC_ID}`, "authentication-required", true);
    expect(screen.queryByText("Sign in to sync your changes")).not.toBeNull();
  });

  it("asks for sign-in from the order status when the account flag is false", () => {
    mountPending(`botOrder:${EPIC_ID}`, "authentication-required", false);
    expect(screen.queryByText("Sign in to sync your changes")).not.toBeNull();
    expect(screen.queryByText("Waiting to sync")).toBeNull();
  });

  it.each(["queued", "delivering"] as const)(
    "shows no note while the order is %s",
    (status) => {
      mountPending(`botOrder:${EPIC_ID}`, status, false);
      expect(screen.queryByText("Waiting to sync")).toBeNull();
      expect(screen.queryByText("Sign in to sync your changes")).toBeNull();
    },
  );

  it("ignores another task's bot-order pending item", () => {
    mountPending("botOrder:other-task", "retrying", false);
    expect(screen.queryByText("Waiting to sync")).toBeNull();
    expect(screen.queryByText("Sign in to sync your changes")).toBeNull();
  });
});
