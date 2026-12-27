/**
 * What the Triggers section writes: create, update and remove, the answers to
 * those writes, and reads that fail. Over a fake connector client
 * (`bot-triggers-test-support.tsx`).
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import {
  BOT,
  STAMP,
  LATER,
  PUSH_DESCRIPTOR,
  PUSH_WITH_MENTION_DESCRIPTOR,
  LINEAR,
  GITHUB,
  GITHUB_G2,
  stored,
  MAIN_ONLY,
  MULTI,
  createServer,
  bindingsKey,
  linearDescriptors,
  saveGateText,
  invalidateOptions,
  only,
  single,
  BASE,
  mount,
  renderTriggers,
  choosePlace,
  editName,
  openEdit,
  placeControl,
  saveButton,
  nothingCanBeSent,
  namedInput,
  branchInput,
  isChecked,
  openService,
  scopeLoaded,
  startTriggersTest,
  endTriggersTest,
} from "./bot-triggers-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: (_taskId: string, userId: string | null) =>
    userId === "user-1" ? "Priya Shah" : null,
}));

const MENTION = { kind: "mention", parameters: {} };

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

describe("Triggers create", () => {
  it("creates the unprefixed option key, and keeps Save off while a checked trigger lacks a required parameter", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded("Linear");
    expect(nothingCanBeSent()).toBe(true);

    await choosePlace(user, "linear", "Repo One");
    // A place alone starts nothing.
    expect(saveGateText()).toBe("open");
    expect(nothingCanBeSent()).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    expect(saveGateText()).toBe("blocked");
    expect(nothingCanBeSent()).toBe(true);
    expect(branchInput().value).toBe("");
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());

    await screen.findByTestId("bot-trigger-remove-id-new");
    const created = single(only(server, "bindings.create"));
    expect(created.binding).toStrictEqual({
      id: "id-new",
      provider: "linear",
      installKey: "L1",
      ...BOT,
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "main" } }],
      createdByUserId: "user-1",
      createdAt: STAMP,
      updatedAt: STAMP,
    });
    expect(Object.hasOwn(created.binding, "environmentId")).toBe(false);
    expect(only(server, "bindings.list")).toHaveLength(2);
    // The form closes once its trigger lands, and the next one starts clean.
    await waitFor(() =>
      expect(
        screen.queryByRole("group", { name: "New Linear trigger" }),
      ).toBeNull(),
    );
    const next = await openService("Linear");
    expect(
      isChecked(within(next).getByRole("checkbox", { name: "Push" })),
    ).toBe(false);
    expect(placeControl("linear").textContent).not.toContain("Repo One");
  });

  it("keeps Save off while a new trigger has a trigger checked and no scope, rather than dropping it", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, BASE);
    const scope = await scopeLoaded("Linear");
    expect(scope.getAttribute("aria-invalid")).toBe("false");

    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });

    expect(scope.getAttribute("aria-invalid")).toBe("true");
    expect(saveGateText()).toBe("blocked");
    expect(nothingCanBeSent()).toBe(true);
    expect(only(server, "bindings.create")).toHaveLength(0);

    await user.click(screen.getByRole("checkbox", { name: "Push" }));

    expect(scope.getAttribute("aria-invalid")).toBe("false");
    expect(saveGateText()).toBe("open");
    expect(nothingCanBeSent()).toBe(true);
  });

  it("sends the stored parameter keys and values when typing in Assignee and Emoji", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [
        {
          ...LINEAR,
          descriptor: {
            scopeKinds: ["repo"],
            triggers: [
              {
                kind: "issue_activity",
                label: "Issue activity",
                sender: "either",
                requiresExistingConversation: false,
                addressesBot: false,
                parameters: [
                  {
                    key: "assigneeAccountIds",
                    type: "string-list",
                    required: false,
                  },
                  { key: "emoji", type: "string", required: false },
                ],
              },
            ],
          },
        },
      ],
    });
    await scopeLoaded("Linear");

    await choosePlace(user, "linear", "Repo One");
    await user.click(screen.getByRole("checkbox", { name: "Issue activity" }));
    // Match both the shown words and the raw key so the write guard runs across label changes.
    fireEvent.change(screen.getByRole("textbox", { name: /^assignee$/i }), {
      target: { value: "acc-1, acc-2" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /^emoji$/i }), {
      target: { value: "eyes" },
    });
    await user.click(saveButton());

    await screen.findByTestId("bot-trigger-remove-id-new");
    const created = single(only(server, "bindings.create"));
    expect(created.binding.triggers).toStrictEqual([
      {
        kind: "issue_activity",
        parameters: {
          assigneeAccountIds: ["acc-1", "acc-2"],
          emoji: "eyes",
        },
      },
    ]);
  });

  it.each(["removed", "not_connected"] as const)(
    "lets G2 save while G1's unsaved trigger is closed by %s",
    async (closure) => {
      const server = createServer({});
      const user = userEvent.setup();
      const { queryClient, rerender } = renderTriggers(server, {
        ...BASE,
        services: [GITHUB, GITHUB_G2],
      });
      await scopeLoaded("GitHub (acme-org)");
      await user.click(screen.getByRole("checkbox", { name: "Push" }));
      expect(saveGateText()).toBe("blocked");
      if (closure === "removed") {
        rerender({ ...BASE, services: [GITHUB_G2] });
      } else {
        server.state.optionsClosed = ["G1"];
        await act(async () => {
          await invalidateOptions(queryClient, server);
        });
        await screen.findByRole("button", {
          name: "Connect GitHub (acme-org)",
        });
        expect(screen.queryByRole("checkbox", { name: "Push" })).toBeNull();
      }

      const second = await openService("GitHub (octo-org)");
      await choosePlace(user, "github", "Repo One");
      await user.click(within(second).getByRole("checkbox", { name: "Push" }));
      fireEvent.change(branchInput(), { target: { value: "g2-branch" } });
      expect(saveButton().disabled).toBe(false);
      await user.click(saveButton());

      await waitFor(() => {
        expect(only(server, "bindings.create")).toHaveLength(1);
        expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
        expect(saveGateText()).toBe("open");
      });
      expect(single(only(server, "bindings.create")).binding).toMatchObject({
        provider: "github",
        installKey: "G2",
        triggers: [{ kind: "push", parameters: { branch: "g2-branch" } }],
      });
      expect(only(server, "bindings.update")).toHaveLength(0);
      expect(only(server, "bindings.remove")).toHaveLength(0);
    },
  );

  it("discards a new trigger whose service closed, and opens it afresh", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    const queryClient = mount(server, { ...BASE, services: [GITHUB] });
    await scopeLoaded("GitHub (acme-org)");
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    server.state.optionsClosed = ["G1"];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });

    await user.click(
      await screen.findByRole("button", { name: "Discard unavailable edits" }),
    );
    expect(saveGateText()).toBe("open");
    server.state.optionsClosed = [];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });
    const reopened = await openService("GitHub (acme-org)");
    expect(
      isChecked(within(reopened).getByRole("checkbox", { name: "Push" })),
    ).toBe(false);
  });
});

describe("Triggers update", () => {
  it("edits only the shown branch and sends every other stored trigger and parameter back as read", async () => {
    const server = createServer({ bindings: [MULTI] });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("main");

    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    const update = single(only(server, "bindings.update"));
    const { paused: _paused, origin: _origin, ...expectedWrite } = MULTI;
    expect(update.binding).toStrictEqual({
      ...expectedWrite,
      updatedAt: STAMP,
      triggers: [
        { kind: "push", parameters: { branch: "release", extra: "kept" } },
        { kind: "push", parameters: { branch: "other", extra: "second" } },
        { kind: "future_kind", parameters: { depth: 3 } },
      ],
    });
    expect(Object.hasOwn(update.binding, "environmentId")).toBe(false);
  });

  it("unchecking Push removes every push instance and keeps the kinds the form does not show", async () => {
    const server = createServer({ bindings: [MULTI] });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "Repo One");
    const existingPush = screen.getByRole("checkbox", { name: "Push" });
    expect(isChecked(existingPush)).toBe(true);

    await user.click(existingPush);

    expect(isChecked(existingPush)).toBe(false);
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    const update = single(only(server, "bindings.update"));
    expect(update.binding.triggers).toStrictEqual([
      { kind: "future_kind", parameters: { depth: 3 } },
    ]);
    expect(update.binding.updatedAt).toBe(STAMP);
    expect(Object.hasOwn(update.binding, "environmentId")).toBe(false);
  });

  it("blocks an edit after its last event is unchecked, and Remove in the form removes the row at once", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    const form = await openEdit(user, "Repo One");

    await user.click(screen.getByTestId("bot-trigger-kind-b1-push"));

    expect(saveGateText()).toBe("blocked");
    expect(nothingCanBeSent()).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);

    await user.click(within(form).getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });
    expect(saveGateText()).toBe("open");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("sends the stamp the last read gave on the next write", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
      expect(only(server, "bindings.list")).toHaveLength(2);
    });

    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("release");
    expect(saveButton().disabled).toBe(true);

    fireEvent.change(branchInput(), { target: { value: "hotfix" } });
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
    });
    const [first, second] = only(server, "bindings.update");
    expect(first.binding.updatedAt).toBe(STAMP);
    expect(second.binding.updatedAt).toBe(LATER);
  });
});

describe("Triggers remove", () => {
  it("sends the removal at once when Remove is pressed", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );

    await user.click(
      await screen.findByRole("button", {
        name: "Remove Linear, Repo One · Push, Branch: main",
      }),
    );

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    expect(screen.queryByTestId("bot-trigger-remove-b1")).toBeNull();
    expect(screen.queryByText("Repo One · Push")).toBeNull();
    const removal = single(only(server, "bindings.remove"));
    expect(removal.query).toStrictEqual({ ...BOT, bindingId: "b1" });
    expect(Object.hasOwn(removal.query, "environmentId")).toBe(false);
  });
});

const NOTE_DESCRIPTOR: ConnectorBindingSchema = {
  scopeKinds: ["repo"],
  triggers: [
    {
      kind: "push",
      label: "Push",
      sender: "either",
      requiresExistingConversation: false,
      addressesBot: false,
      parameters: [
        { key: "branch", type: "string", required: true },
        { key: "note", type: "string", required: false },
      ],
    },
  ],
};

describe("Triggers write answers", () => {
  it("keeps a touched branch on a newer row and sends it on the next Save", async () => {
    const row = stored({
      id: "b1",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:1",
      triggers: [
        { kind: "push", parameters: { branch: "main", note: "kept" } },
        { kind: "push", parameters: { branch: "other", extra: "second" } },
        { kind: "future_kind", parameters: { depth: 3 } },
      ],
    });
    const server = createServer({ bindings: [row] });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: NOTE_DESCRIPTOR }],
    });
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    const fresh: ConnectorBindingDetails = {
      ...row,
      updatedAt: LATER,
      triggers: [
        { kind: "push", parameters: { branch: "main", note: "theirs" } },
        { kind: "future_kind", parameters: { depth: 9 } },
      ],
    };
    server.state.bindings = [fresh];
    server.state.writeFailure = { kind: "stale" };

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
      expect(branchInput().value).toBe("release");
      expect(namedInput("Note").value).toBe("theirs");
    });
    expect(screen.getByText("Couldn't save")).toBeTruthy();
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      updatedAt: STAMP,
      triggers: [
        { kind: "push", parameters: { branch: "release", note: "kept" } },
        { kind: "push", parameters: { branch: "other", extra: "second" } },
        { kind: "future_kind", parameters: { depth: 3 } },
      ],
    });

    server.state.writeFailure = null;
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
    });
    const second = only(server, "bindings.update")[1];
    const { paused: _paused, origin: _origin, ...expectedWrite } = fresh;
    expect(second.binding).toStrictEqual({
      ...expectedWrite,
      triggers: [
        { kind: "push", parameters: { branch: "release", note: "theirs" } },
        { kind: "future_kind", parameters: { depth: 9 } },
      ],
    });
    expect(Object.hasOwn(second.binding, "environmentId")).toBe(false);
  });

  it.each([
    {
      name: "another window removed",
      descriptor: PUSH_DESCRIPTOR,
      triggers: MAIN_ONLY.triggers,
      left: [],
    },
    {
      name: "another window removed, and whose mentions stayed",
      descriptor: PUSH_WITH_MENTION_DESCRIPTOR,
      triggers: [...MAIN_ONLY.triggers, MENTION],
      left: [{ ...MAIN_ONLY, triggers: [MENTION], updatedAt: LATER }],
    },
  ])(
    "adds the edit of a trigger $name as a new one, so what the person typed isn't lost",
    async ({ descriptor, triggers, left }) => {
      const server = createServer({ bindings: [{ ...MAIN_ONLY, triggers }] });
      const user = userEvent.setup();
      mount(server, { ...BASE, services: [{ ...LINEAR, descriptor }] });
      await openEdit(user, "Repo One");
      fireEvent.change(branchInput(), { target: { value: "release" } });
      server.state.bindings = left;
      server.state.writeFailure = { kind: "stale" };

      await user.click(saveButton());

      const form = await screen.findByRole("group", {
        name: "New Linear trigger",
      });
      expect(await within(form).findByText("Couldn't save")).toBeTruthy();
      expect(branchInput().value).toBe("release");
      expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
      expect(document.activeElement).toBe(form);
      expect(only(server, "bindings.create")).toHaveLength(0);

      server.state.writeFailure = null;
      await waitFor(() => expect(saveButton().disabled).toBe(false));
      await user.click(saveButton());

      await screen.findByRole("button", { name: editName("Repo One") });
      expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
      expect(single(only(server, "bindings.create")).binding).toMatchObject({
        provider: "linear",
        installKey: "L1",
        scopeKey: "repo:1",
        triggers: [{ kind: "push", parameters: { branch: "release" } }],
      });
      expect(only(server, "bindings.update")).toHaveLength(1);
    },
  );

  it("keeps the edit and reads nothing again when the write is unavailable", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.writeFailure = { kind: "unavailable" };

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
      expect(saveButton().disabled).toBe(false);
    });
    expect(branchInput().value).toBe("release");
    expect(screen.getByText("Couldn't save")).toBeTruthy();
    expect(only(server, "bindings.list")).toHaveLength(1);
  });
});

describe("Triggers reads that fail", () => {
  it("says the bindings read failed and loads on Retry", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      bindingsFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, BASE);

    expect(await screen.findByText("Couldn't load Triggers.")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Event triggers" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("Linear")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);

    server.state.bindingsFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Linear")).toBeTruthy();
    expect(screen.queryByText("Couldn't load Triggers.")).toBeNull();
  });

  it("keeps a branch edit through an outage and sends it after Retry", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.bindingsFailure = { kind: "unavailable" };
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: bindingsKey(server),
      });
    });

    expect(await screen.findByText("Couldn't load Triggers.")).toBeTruthy();
    // The known row stays, and nothing on it can be changed.
    expect(screen.getByText("Repo One · Push")).toBeTruthy();
    expect(screen.getByRole("switch").hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    server.state.bindingsFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(branchInput().value).toBe("release");
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(
      single(only(server, "bindings.update")).binding.triggers,
    ).toStrictEqual([{ kind: "push", parameters: { branch: "release" } }]);
  });

  it("keeps a branch edit while the bindings read is in flight", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    const gate = Promise.withResolvers<void>();
    server.state.listHold = gate.promise;
    act(() => {
      void queryClient.resetQueries({
        queryKey: bindingsKey(server),
      });
    });

    expect(await screen.findByTestId("bot-triggers-loading")).toBeTruthy();
    gate.resolve();

    await waitFor(() => {
      expect(branchInput().value).toBe("release");
      expect(saveButton().disabled).toBe(false);
    });
  });
});
