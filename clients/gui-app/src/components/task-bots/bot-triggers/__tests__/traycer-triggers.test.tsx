import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  BASE,
  createServer,
  endTriggersTest,
  mount,
  only,
  SENTRY,
  SENTRY_ROW,
  showServices,
  startTriggersTest,
  stored,
} from "./bot-triggers-test-support";
import { TRAYCER_EVENTS } from "./traycer-trigger-test-support";
import { StandingServer } from "@/hooks/bot-triggers/__tests__/standing-test-support";

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const MOUNT = {
  ...BASE,
  services: [
    SENTRY,
    {
      ...SENTRY,
      provider: "traycer" as const,
      installKey: "traycer",
      descriptor: TRAYCER_EVENTS,
    },
  ],
};

function traycerRow(
  id: string,
  parameters: ConnectorBindingWrite["triggers"][number]["parameters"],
  scopeName: string | undefined,
) {
  return {
    ...stored({
      id,
      provider: "traycer",
      installKey: "traycer",
      scopeKey: "all",
      triggers: [{ kind: "notification", parameters }],
    }),
    scopeName,
    origin: "chat" as const,
  };
}

function taskRow(
  kind: string,
  id: string,
  parameters: ConnectorBindingWrite["triggers"][number]["parameters"],
  instruction: string | undefined,
) {
  return {
    ...traycerRow(id, parameters, undefined),
    triggers: [{ kind, parameters }],
    instruction,
  };
}

describe("Traycer's triggers", () => {
  it("shows what to do on a work row, struck through while it is removed", async () => {
    const instruction = "Check the delivery.\nTell me what is left.";
    const told = taskRow(
      "work",
      "w1",
      { changes: ["delivered", "reported"] },
      instruction,
    );
    const untold = taskRow("work", "w2", { startedByMe: true }, undefined);
    const added = taskRow("task.created", "w3", {}, undefined);
    const server = createServer({
      bindings: [told, untold, added],
      intercept: (request) => {
        if (request.op === "bindings.remove") {
          server.state.bindings = [untold, added];
          return Promise.resolve({
            kind: "ok",
            answer: { op: "bindings.remove", restorable: true },
          });
        }
        if (request.op === "bindings.restore") {
          server.state.bindings = [told, untold, added];
          return Promise.resolve({
            kind: "ok",
            answer: { op: "bindings.restore", binding: told },
          });
        }
        return null;
      },
    });
    const user = userEvent.setup();
    mount(server, MOUNT);
    const list = await screen.findByRole("list", { name: "Event triggers" });
    const rows = () => within(list).getAllByRole("listitem");
    const struck = () =>
      within(list)
        .getByText("What to do")
        .nextElementSibling?.classList.contains("line-through");

    expect(rows().map((row) => row.textContent)).toEqual([
      `TraycerAll tasks you own · Work itemDelivered, ReportedWhat to do${instruction}From chat`,
      "TraycerTasks Tracy started · Work itemAll changesFrom chat",
      "TraycerAll tasks you own · Task createdFrom chat",
    ]);
    expect(struck()).toBe(false);

    await user.click(
      within(rows()[0]).getByRole("button", { name: /^Remove Traycer/ }),
    );
    const undo = await screen.findByRole("button", { name: /^Undo: Traycer/ });
    expect(struck()).toBe(true);

    await user.click(undo);
    await waitFor(() => expect(struck()).toBe(false));
  });

  it("says each row clearly, to pause or remove but not edit or add", async () => {
    const server = createServer({
      bindings: [
        traycerRow(
          "tr1",
          {
            startedByMe: true,
            kinds: ["needs_action", "failure"],
            debounceMs: 1_000,
            throttleMs: 600_000,
          },
          undefined,
        ),
        traycerRow(
          "tr2",
          { taskIds: ["t1", "t2"], categories: ["task"] },
          "Billing, Checkout",
        ),
        traycerRow("tr3", {}, "Docs"),
      ],
    });
    mount(server, MOUNT);
    const list = await screen.findByRole("list", { name: "Event triggers" });

    expect(
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual([
      "TraycerTasks Tracy started · NotificationNeeds action, Failure · All categoriesFrom chat",
      "TraycerBilling, Checkout · NotificationAll kinds · Task activityFrom chat",
      "TraycerAll notifications · NotificationAll kinds · All categoriesFrom chat",
    ]);
    expect(within(list).queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(within(list).getAllByRole("switch")).toHaveLength(3);
    expect(
      within(list).getAllByRole("button", { name: /^Remove / }),
    ).toHaveLength(3);
    const services = within(await showServices());
    services.getByRole("button", { name: "Sentry" });
    expect(services.queryByRole("button", { name: "Traycer" })).toBeNull();
  });

  it("reads what the bot may do again only after a Traycer removal", async () => {
    const standing = new StandingServer();
    standing.rows = [
      {
        provider: "traycer",
        action: "set_up",
        label: "Add and change triggers",
        allowedBy: null,
      },
    ];
    const server = createServer({
      bindings: [SENTRY_ROW, traycerRow("tr1", {}, undefined)],
      intercept: (request) => {
        if (request.op === "standing.list") return standing.answer(request);
        // The server ends the lasting yes along with the trigger.
        if (
          request.op === "bindings.remove" &&
          request.query.bindingId === "tr1"
        )
          standing.rows = [];
        return null;
      },
    });
    const user = userEvent.setup();
    mount(server, MOUNT);
    await screen.findByRole("region", { name: "Without asking" });

    await user.click(screen.getByRole("button", { name: /^Remove Sentry/ }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^Remove Sentry/ }),
      ).toBeNull(),
    );
    expect(only(server, "standing.list")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /^Remove Traycer/ }));

    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Without asking" }),
      ).toBeNull(),
    );
    expect(only(server, "bindings.remove")).toHaveLength(2);
    expect(only(server, "standing.list")).toHaveLength(2);
  });
});
