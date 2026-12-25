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
  MENTION_ONLY_DESCRIPTOR,
  LINEAR,
  GITHUB,
  GITHUB_G2,
  stored,
  MAIN_ONLY,
  SECOND,
  GITHUB_ROW,
  MULTI,
  createServer,
  bindingsKey,
  descriptorsKey,
  linearDescriptors,
  githubDescriptors,
  refreshDescriptors,
  saveGateText,
  invalidateOptions,
  only,
  single,
  BASE,
  mount,
  renderTriggers,
  openCombobox,
  chooseOption,
  githubCards,
  saveButton,
  nothingCanBeSent,
  namedInput,
  branchInput,
  nth,
  isChecked,
  branchValue,
  openService,
  scopeLoaded,
  removeBinding,
  deferred,
  startTriggersTest,
  endTriggersTest,
} from "./bot-triggers-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: (_taskId: string, userId: string | null) =>
    userId === "user-1" ? "Priya Shah" : null,
}));

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

describe("Triggers create", () => {
  it("creates the unprefixed option key, and keeps Save off while a checked trigger lacks a required parameter", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded("Linear");
    expect(nothingCanBeSent()).toBe(true);

    openCombobox("Scope");
    chooseOption("Repo One");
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
    await waitFor(() => {
      expect(
        screen.queryByRole("group", { name: "New Linear trigger" }),
      ).toBeNull();
    });
    const next = await openService("Linear");
    expect(
      isChecked(within(next).getByRole("checkbox", { name: "Push" })),
    ).toBe(false);
    expect(
      within(next).getByRole("combobox", { name: "Scope" }).textContent,
    ).not.toContain("Repo One");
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

  it("sends the stored parameter keys and values when typing in Assignee account IDs and Emoji", async () => {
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

    openCombobox("Scope");
    chooseOption("Repo One");
    await user.click(screen.getByRole("checkbox", { name: "Issue activity" }));
    // Match both the shown words and the raw key so the write guard runs across label changes.
    fireEvent.change(
      screen.getByRole("textbox", { name: /^assignee\s*account\s*ids$/i }),
      { target: { value: "acc-1, acc-2" } },
    );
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
      await scopeLoaded("GitHub (octo-org)");
      const [cardG1, cardG2] = await githubCards();
      if (closure === "removed") {
        rerender({ ...BASE, services: [GITHUB_G2] });
      } else {
        server.state.optionsClosed = ["G1"];
        await act(async () => {
          await invalidateOptions(queryClient, server);
        });
        await within(cardG1).findByTestId("bot-trigger-connectors-github");
        expect(
          within(cardG1).queryByRole("checkbox", { name: "Push" }),
        ).toBeNull();
      }

      await waitFor(() => {
        expect(saveGateText()).toBe(closure === "removed" ? "open" : "blocked");
      });

      fireEvent.keyDown(
        within(cardG2).getByRole("combobox", { name: "Scope" }),
        { key: "ArrowDown" },
      );
      chooseOption("Repo One");
      await user.click(within(cardG2).getByRole("checkbox", { name: "Push" }));
      fireEvent.change(
        within(cardG2).getByRole("textbox", { name: "Branch" }),
        {
          target: { value: "g2-branch" },
        },
      );
      expect(saveButton().disabled).toBe(false);
      await user.click(saveButton());

      await waitFor(() => {
        expect(only(server, "bindings.create")).toHaveLength(1);
        expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
        expect(saveGateText()).toBe(closure === "removed" ? "open" : "blocked");
      });
      expect(single(only(server, "bindings.create")).binding).toMatchObject({
        provider: "github",
        installKey: "G2",
        triggers: [{ kind: "push", parameters: { branch: "g2-branch" } }],
      });
      expect(only(server, "bindings.update")).toHaveLength(0);
      expect(only(server, "bindings.remove")).toHaveLength(0);

      if (closure === "not_connected") {
        await user.click(
          screen.getByRole("button", { name: "Discard unavailable edits" }),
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
      }
    },
  );
});

describe("Triggers update", () => {
  it("keeps a staged whole-row removal unavailable when the catalogue adds an addressed event before Save", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await scopeLoaded("Linear");
    await removeBinding(user, "b1");

    await refreshDescriptors(
      queryClient,
      server,
      linearDescriptors(PUSH_WITH_MENTION_DESCRIPTOR),
    );
    server.state.bindings = server.state.bindings.map((binding) =>
      binding.id === "b1"
        ? {
            ...binding,
            triggers: [
              ...binding.triggers,
              { kind: "mention", parameters: {} },
            ],
          }
        : binding,
    );
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
      expect(
        screen.getByRole("button", { name: "Discard unavailable edits" }),
      ).toBeTruthy();
    });
    await user.click(saveButton());

    expect(only(server, "bindings.remove")).toHaveLength(0);
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("keeps a staged removal unavailable when the last ordinary definition disappears", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await scopeLoaded("Linear");
    await removeBinding(user, "b1");
    await refreshDescriptors(
      queryClient,
      server,
      linearDescriptors(MENTION_ONLY_DESCRIPTOR),
    );

    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
      expect(
        screen.getByRole("button", { name: "Discard unavailable edits" }),
      ).toBeTruthy();
    });
    expect(only(server, "bindings.remove")).toHaveLength(0);

    await user.click(
      screen.getByRole("button", { name: "Discard unavailable edits" }),
    );
    expect(saveGateText()).toBe("open");
    expect(only(server, "bindings.remove")).toHaveLength(0);
  });

  it("rechecks the next row after an ordinary removal when a refreshed row gains an addressed event", async () => {
    const firstRemoval = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: firstRemoval.promise,
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));
    await user.click(await screen.findByTestId("bot-trigger-remove-b2"));
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.remove")).toHaveLength(1),
    );

    server.state.bindings = server.state.bindings.map((row) =>
      row.id === "b2"
        ? {
            ...row,
            triggers: [...row.triggers, { kind: "mention", parameters: {} }],
          }
        : row,
    );
    await refreshDescriptors(
      queryClient,
      server,
      linearDescriptors(PUSH_WITH_MENTION_DESCRIPTOR),
    );
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    firstRemoval.resolve();

    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });
    expect(only(server, "bindings.remove")[0]?.query.bindingId).toBe("b1");
    expect(server.state.bindings.some((row) => row.id === "b2")).toBe(true);
  });

  it("stops the next whole-row removal when its ordinary event definition disappears mid-save", async () => {
    const firstRemoval = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: firstRemoval.promise,
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));
    await user.click(await screen.findByTestId("bot-trigger-remove-b2"));
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.remove")).toHaveLength(1),
    );

    await refreshDescriptors(
      queryClient,
      server,
      linearDescriptors(MENTION_ONLY_DESCRIPTOR),
    );
    firstRemoval.resolve();

    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });
    expect(only(server, "bindings.remove")[0]?.query.bindingId).toBe("b1");
    expect(server.state.bindings.some((row) => row.id === "b2")).toBe(true);
    expect(
      screen.getByRole("button", { name: "Discard unavailable edits" }),
    ).toBeTruthy();
  });

  it("blocks the next removal when descriptors become not_found with cached data", async () => {
    const firstRemoval = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: firstRemoval.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));
    await user.click(await screen.findByTestId("bot-trigger-remove-b2"));
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.remove")).toHaveLength(1),
    );

    server.state.descriptors = null;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: descriptorsKey(server) });
    });
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(2),
    );
    expect(queryClient.getQueryData(descriptorsKey(server))).toEqual(
      linearDescriptors(PUSH_DESCRIPTOR),
    );
    expect(
      queryClient.getQueryState(descriptorsKey(server))?.isInvalidated,
    ).toBe(true);
    firstRemoval.resolve();

    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });
    expect(only(server, "bindings.remove")[0]?.query.bindingId).toBe("b1");
    expect(server.state.bindings.some((row) => row.id === "b2")).toBe(true);
  });

  it("edits only the shown branch and sends every other stored trigger and parameter back as read", async () => {
    const server = createServer({ bindings: [MULTI] });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded("Linear");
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
    await scopeLoaded("Linear");
    const existingPush = nth(
      screen.getAllByRole("checkbox", { name: "Push" }),
      0,
    );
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

  it("blocks an edit after its last event is unchecked until the row is explicitly removed", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await scopeLoaded("Linear");

    await user.click(screen.getByTestId("bot-trigger-kind-b1-push"));

    expect(saveGateText()).toBe("blocked");
    expect(nothingCanBeSent()).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);

    await user.click(screen.getByTestId("bot-trigger-remove-b1"));
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("sends the stamp the last read gave on the next write", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded("Linear");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(branchInput().value).toBe("release");
      expect(only(server, "bindings.list")).toHaveLength(2);
      expect(nothingCanBeSent()).toBe(true);
    });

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
  it("hides the row at once and sends the removal on Save", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await scopeLoaded("Linear");

    await user.click(screen.getByRole("button", { name: "Remove" }));

    expect(screen.queryByTestId("bot-trigger-remove-b1")).toBeNull();
    expect(screen.queryByText("Repo One")).toBeNull();
    expect(only(server, "bindings.remove")).toHaveLength(0);
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    const removal = single(only(server, "bindings.remove"));
    expect(removal.query).toStrictEqual({ ...BOT, bindingId: "b1" });
    expect(Object.hasOwn(removal.query, "environmentId")).toBe(false);
  });

  it("keeps G2's missing removal pending without stopping a later G1 update", async () => {
    const hold = deferred();
    const g2 = { ...GITHUB_ROW, id: "g2", installKey: "G2" };
    const other = { ...GITHUB_ROW, id: "other", scopeKey: "repo:2" };
    const server = createServer({
      bindings: [GITHUB_ROW, g2, other],
      descriptors: githubDescriptors(PUSH_DESCRIPTOR),
      removeHold: hold.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, {
      ...BASE,
      services: [GITHUB, GITHUB_G2],
    });
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-g1"));
    await user.click(screen.getByTestId("bot-trigger-remove-g2"));
    fireEvent.change(
      screen.getByTestId("bot-trigger-param-other-push-branch"),
      {
        target: { value: "release" },
      },
    );
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });

    server.state.bindings = [GITHUB_ROW, other];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    server.state.removeHold = null;
    hold.resolve();

    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(saveGateText()).toBe("blocked");
    });
    expect(single(only(server, "bindings.remove")).query.bindingId).toBe("g1");
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: "other",
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });

    server.state.bindings.push(g2);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(saveGateText()).toBe("open");
      expect(nothingCanBeSent()).toBe(true);
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });
    expect(
      only(server, "bindings.remove").map((call) => call.query.bindingId),
    ).toEqual(["g1", "g2"]);
    expect(only(server, "bindings.update")).toHaveLength(1);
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
  it.each(["replacement", "newer version"] as const)(
    "does not rebase a planned update onto a %s while an earlier update is pending",
    async (change) => {
      const held = deferred();
      const server = createServer({
        bindings: [MAIN_ONLY, SECOND],
        writeAnswerHold: held.promise,
      });
      const user = userEvent.setup();
      const queryClient = mount(server, BASE);
      const branch = "bot-trigger-param-b2-push-branch";
      fireEvent.change(await screen.findByTestId(branch), {
        target: { value: "topic" },
      });
      fireEvent.change(screen.getByTestId("bot-trigger-param-b1-push-branch"), {
        target: { value: "release" },
      });
      await user.click(saveButton());
      await waitFor(() => {
        expect(single(only(server, "bindings.update")).binding.id).toBe("b1");
      });

      const refreshed =
        change === "replacement"
          ? { ...SECOND, id: "replacement" }
          : { ...SECOND, updatedAt: LATER };
      server.state.bindings = server.state.bindings.map((row) =>
        row.id === SECOND.id ? refreshed : row,
      );
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
      });
      if (change === "newer version")
        server.state.writeFailure = { kind: "stale" };
      server.state.writeAnswerHold = null;
      held.resolve();

      if (change === "replacement") {
        await waitFor(() =>
          expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull(),
        );
        expect(only(server, "bindings.update")).toHaveLength(1);
        expect(branchValue("bot-trigger-param-replacement-push-branch")).toBe(
          "dev",
        );
        expect(saveGateText()).toBe("blocked");
        await user.click(
          screen.getByRole("button", { name: "Discard unavailable edits" }),
        );
        expect(saveGateText()).toBe("open");
        return;
      }

      await screen.findByText("Couldn't save Triggers. Save again to retry.");
      expect(only(server, "bindings.update")).toMatchObject([
        { binding: { id: "b1" } },
        { binding: { id: "b2", updatedAt: STAMP } },
      ]);
      expect(branchValue(branch)).toBe("topic");

      server.state.writeFailure = null;
      await user.click(saveButton());
      await waitFor(() => {
        expect(only(server, "bindings.update")).toHaveLength(3);
        expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      });
      expect(only(server, "bindings.update")[2].binding).toMatchObject({
        id: "b2",
        updatedAt: LATER,
        triggers: [{ kind: "push", parameters: { branch: "topic" } }],
      });
    },
  );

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
    await scopeLoaded("Linear");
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
    expect(
      screen.getByText("Couldn't save Triggers. Save again to retry."),
    ).toBeTruthy();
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

  it("does not write a row the reread no longer has", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded("Linear");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.bindings = [];
    server.state.writeFailure = { kind: "stale" };

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    expect(screen.queryByTestId("bot-trigger-remove-b1")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    expect(nothingCanBeSent()).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it("keeps the edit and reads nothing again when the write is unavailable", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded("Linear");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.writeFailure = { kind: "unavailable" };

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
      expect(saveButton().disabled).toBe(false);
    });
    expect(branchInput().value).toBe("release");
    expect(
      screen.getByText("Couldn't save Triggers. Save again to retry."),
    ).toBeTruthy();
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
    await scopeLoaded("Linear");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.bindingsFailure = { kind: "unavailable" };
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: bindingsKey(server),
      });
    });

    expect(await screen.findByText("Couldn't load Triggers.")).toBeTruthy();
    expect(screen.queryByText("Linear")).toBeNull();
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
    const queryClient = mount(server, BASE);
    await scopeLoaded("Linear");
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
