/**
 * One trigger's form, with Sentry's events: what it opens with, Cancel, focus,
 * and what Save sends. Over a fake connector client
 * (`bot-triggers-test-support.tsx`).
 */
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import {
  BASE,
  GITHUB,
  GITHUB_EVENTS,
  GITHUB_ROW,
  LINEAR,
  STAMP,
  cancelForm,
  choosePlace,
  createServer,
  endTriggersTest,
  isChecked,
  mount,
  only,
  openEdit,
  openService,
  placeControl,
  saveButton,
  single,
  startTriggersTest,
} from "./bot-triggers-test-support";
import {
  PROJECTS,
  SENTRY_EVENTS,
  SENTRY_FORM,
  sentryRow,
} from "./sentry-trigger-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => null,
}));

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const SENTRY_ONLY = { ...BASE, services: [SENTRY_FORM] };
const INBOX_ROW = sentryRow("project:123", [
  { kind: "issue.created", parameters: {} },
]);

function box(name: string): HTMLElement {
  return screen.getByRole("checkbox", { name });
}

describe("what a new trigger's form opens with", () => {
  it("starts Sentry on all projects and Issue created, savable, with nothing to lose yet", async () => {
    const server = createServer({ options: PROJECTS });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [SENTRY_FORM, LINEAR] });

    await openService("Sentry");

    expect(placeControl("sentry").textContent).toBe("All projects");
    expect(isChecked(box("Issue created"))).toBe(true);
    expect(isChecked(box("Issue resolved"))).toBe(false);
    expect(saveButton().disabled).toBe(false);
    expect(screen.getByTestId("triggers-writes").textContent).toBe("0");

    await user.click(box("Issue resolved"));
    expect(screen.getByTestId("triggers-writes").textContent).toBe("1");

    await cancelForm(user);
    await openService("Linear");
    expect(isChecked(box("Push"))).toBe(false);
    expect(saveButton().disabled).toBe(true);
  });
});

describe("an event that is offered no longer", () => {
  const GITHUB_ONLY = {
    ...BASE,
    services: [{ ...GITHUB, descriptor: GITHUB_EVENTS }],
  };

  it("isn't in a new trigger's form", async () => {
    mount(createServer({}), GITHUB_ONLY);

    await openService("GitHub (acme-org)");

    expect(box("New pull requests")).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", { name: "Failed check suites" }),
    ).toBeNull();
  });

  it("stays in the form of a trigger that has it, also once it is unticked", async () => {
    const server = createServer({
      bindings: [
        {
          ...GITHUB_ROW,
          triggers: [{ kind: "check_suite_failed", parameters: {} }],
        },
      ],
    });
    const user = userEvent.setup();
    mount(server, GITHUB_ONLY);
    await openEdit(user, "Repo One");
    expect(isChecked(box("Failed check suites"))).toBe(true);

    await user.click(box("Failed check suites"));
    expect(isChecked(box("Failed check suites"))).toBe(false);
    await user.click(box("Failed check suites"));

    expect(isChecked(box("Failed check suites"))).toBe(true);
  });
});

describe("Cancel", () => {
  it("sends nothing and opens a new trigger afresh", async () => {
    const server = createServer({ options: PROJECTS });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openService("Sentry");
    await choosePlace(user, "sentry", "Web");
    await user.click(box("Issue resolved"));

    await cancelForm(user);
    await openService("Sentry");

    expect(placeControl("sentry").textContent).toBe("All projects");
    expect(isChecked(box("Issue resolved"))).toBe(false);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it("puts a stored trigger's values back", async () => {
    const server = createServer({ options: PROJECTS, bindings: [INBOX_ROW] });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openEdit(user, "Inbox");
    await choosePlace(user, "sentry", "Web");
    await user.click(box("Issue resolved"));

    await cancelForm(user);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    await openEdit(user, "Inbox");

    expect(placeControl("sentry").textContent).toBe("Inbox");
    expect(isChecked(box("Issue resolved"))).toBe(false);
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
  });
});

describe("where focus goes", () => {
  it("moves into the form and, once a new trigger is saved, to Add by hand", async () => {
    const server = createServer({ options: PROJECTS, bindings: [INBOX_ROW] });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);

    const edit = await openEdit(user, "Inbox");
    expect(document.activeElement).toBe(edit);
    await cancelForm(user);

    const added = await openService("Sentry");
    expect(document.activeElement).toBe(added);
    await user.click(saveButton());
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add by hand" }),
      );
    });
  });

  it("goes back to the row's Edit once its edit is saved", async () => {
    const server = createServer({ options: PROJECTS, bindings: [INBOX_ROW] });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openEdit(user, "Inbox");
    await user.click(box("Issue resolved"));

    await user.click(saveButton());

    await waitFor(() => {
      expect(screen.queryByRole("group", { name: /^Edit / })).toBeNull();
    });
    expect(document.activeElement).toBe(
      screen.getByRole("button", {
        name: "Edit Sentry, Inbox, Issue created · All levels, Issue resolved",
      }),
    );
  });

  it("goes to Add by hand after Remove in the form", async () => {
    const server = createServer({ options: PROJECTS, bindings: [INBOX_ROW] });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    const form = await openEdit(user, "Inbox");

    await user.click(within(form).getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(screen.queryByRole("list", { name: "Event triggers" })).toBeNull();
    });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add by hand" }),
    );
  });

  it("goes back to the row's Edit after Cancel", async () => {
    const server = createServer({ options: PROJECTS, bindings: [INBOX_ROW] });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openEdit(user, "Inbox");

    await cancelForm(user);

    expect(document.activeElement).toBe(
      screen.getByRole("button", {
        name: "Edit Sentry, Inbox · Issue created, All levels",
      }),
    );
  });
});

describe("a stored trigger's place", () => {
  it("is changed by sending the new place and everything else as read", async () => {
    const row = sentryRow("project:123", [
      { kind: "issue.created", parameters: { levels: ["fatal"] } },
      { kind: "future.kind", parameters: { depth: 3 } },
    ]);
    const server = createServer({ options: PROJECTS, bindings: [row] });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openEdit(user, "Inbox");

    await choosePlace(user, "sentry", "Web");
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    const { paused: _paused, origin: _origin, ...asRead } = row;
    expect(single(only(server, "bindings.update")).binding).toStrictEqual({
      ...asRead,
      updatedAt: STAMP,
      scopeKey: "project:456",
    });
  });

  it("is fixed on a trigger that also answers mentions, and Remove keeps the mention", async () => {
    const mentioned: ConnectorBindingSchema = {
      ...SENTRY_EVENTS,
      triggers: [
        ...SENTRY_EVENTS.triggers,
        {
          kind: "mention",
          label: "Mention",
          sender: "human",
          requiresExistingConversation: false,
          addressesBot: true,
          parameters: [],
        },
      ],
    };
    const server = createServer({
      options: PROJECTS,
      bindings: [
        sentryRow("project:123", [
          { kind: "issue.created", parameters: {} },
          { kind: "mention", parameters: {} },
        ]),
      ],
    });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...SENTRY_FORM, descriptor: mentioned }],
    });
    const form = await openEdit(user, "Inbox");
    expect(placeControl("sentry")).toHaveProperty("disabled", true);

    await user.click(within(form).getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(
      single(only(server, "bindings.update")).binding.triggers,
    ).toStrictEqual([{ kind: "mention", parameters: {} }]);
    expect(only(server, "bindings.remove")).toHaveLength(0);
  });
});

describe("what the form keeps", () => {
  it("says Couldn't save in the form, keeping its values, until it is opened again", async () => {
    const server = createServer({
      options: PROJECTS,
      bindings: [INBOX_ROW],
      writeFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    const form = await openEdit(user, "Inbox");
    await user.click(box("Issue resolved"));

    await user.click(saveButton());

    expect(await within(form).findByText("Couldn't save")).toBeTruthy();
    expect(isChecked(box("Issue resolved"))).toBe(true);
    await cancelForm(user);
    await openEdit(user, "Inbox");
    expect(screen.queryByText("Couldn't save")).toBeNull();
  });

  it("says the bot already has a trigger the server refuses as one, until the form changes", async () => {
    const server = createServer({
      options: PROJECTS,
      bindings: [INBOX_ROW],
      writeFailure: { kind: "duplicate" },
    });
    const user = userEvent.setup();
    mount(server, SENTRY_ONLY);
    await openService("Sentry");
    await choosePlace(user, "sentry", "Inbox");

    await user.click(saveButton());

    expect(
      await screen.findByText("This bot already has a trigger for this."),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't save")).toBeNull();
    await user.click(box("Issue resolved"));
    expect(
      screen.queryByText("This bot already has a trigger for this."),
    ).toBeNull();
  });

  it("draws no field for a parameter Traycer fills in, and sends it back as read", async () => {
    const organization = {
      key: "organization",
      type: "string" as const,
      required: false,
      filled: true as const,
    };
    const descriptor: ConnectorBindingSchema = {
      ...SENTRY_EVENTS,
      triggers: [
        {
          kind: "issue.resolved",
          label: "Issue resolved",
          sender: "system",
          requiresExistingConversation: false,
          addressesBot: false,
          parameters: [organization],
        },
        ...SENTRY_EVENTS.triggers.slice(0, 1),
      ],
    };
    const server = createServer({
      options: PROJECTS,
      bindings: [
        sentryRow("project:123", [
          { kind: "issue.resolved", parameters: { organization: "acme" } },
        ]),
      ],
    });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...SENTRY_FORM, descriptor }],
    });
    await openEdit(user, "Inbox");
    expect(screen.queryByRole("textbox")).toBeNull();

    await user.click(box("Issue created"));
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(
      single(only(server, "bindings.update")).binding.triggers,
    ).toStrictEqual([
      { kind: "issue.resolved", parameters: { organization: "acme" } },
      { kind: "issue.created", parameters: {} },
    ]);
  });
});
