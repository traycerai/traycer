/**
 * The Triggers section held across sign-in, disconnect and undo, its scope
 * labels, its page, and save and conflict races. Over a fake
 * connector client (`bot-triggers-test-support.tsx`).
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  BOT,
  BOT_B,
  readScope,
  linearDescriptors,
  LATER,
  PUSH_DESCRIPTOR,
  LINEAR,
  LINEAR_DISCONNECTED,
  GITHUB,
  GITHUB_G2,
  JIRA,
  MAIN_ONLY,
  GITHUB_ROW,
  JIRA_ROW,
  SENTRY_ROW,
  createServer,
  bindingsKey,
  cachedTriggers,
  saveGateText,
  invalidateOptions,
  only,
  single,
  BASE,
  triggerTree,
  mount,
  renderTriggers,
  signIn,
  choosePlace,
  editName,
  openEdit,
  openPlaces,
  placeControl,
  saveButton,
  nothingCanBeSent,
  branchInput,
  isChecked,
  branchValue,
  controlDisabled,
  scopeLoaded,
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

describe("Triggers held across sign-in, disconnect, and undo", () => {
  it("lists a stored Sentry trigger read-only on a first failed read", async () => {
    const server = createServer({
      descriptors: {
        ...linearDescriptors(PUSH_DESCRIPTOR),
        failed: ["sentry"],
      },
      bindings: [
        MAIN_ONLY,
        {
          ...SENTRY_ROW,
          scopeName: "Inbox",
          triggers: [{ kind: "issue.resolved", parameters: {} }],
        },
      ],
    });
    mount(server, { ...BASE, services: [] });
    await screen.findByText("Couldn't load Triggers.");
    const list = await screen.findByRole("list", { name: "Event triggers" });
    const row = within(list)
      .getAllByRole("listitem")
      .find((item) => item.textContent.includes("Sentry"));
    if (!row) throw new Error("Missing Sentry trigger");
    expect(row.textContent).toContain("Inbox");
    expect(row.textContent).toContain("issue.resolved");
    expect(within(row).queryByRole("button")).toBeNull();
    expect(within(row).queryByRole("switch")).toBeNull();
    expect(
      within(list).getByRole("button", { name: /^Edit Linear/ }),
    ).toBeTruthy();
  });

  it("does not show an empty tab or refresh bindings when a first read fails for two services", async () => {
    const server = createServer({
      descriptors: { providers: [], failed: ["jira", "linear"] },
      bindings: [MAIN_ONLY],
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [], onAsk: () => undefined });
    await screen.findByText("Couldn't load Triggers.");
    expect(screen.queryByText("No triggers")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add by hand" })).toBeNull();
    const reads = only(server, "bindings.list").length;
    server.state.descriptors = linearDescriptors(PUSH_DESCRIPTOR);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await openEdit(user, "Repo One");
    expect(only(server, "bindings.list")).toHaveLength(reads);
  });

  it("keeps the Jira draft when only Linear answers and retries only descriptors", async () => {
    const linear = linearDescriptors(PUSH_DESCRIPTOR);
    const descriptors = {
      providers: [
        ...linear.providers,
        {
          provider: "jira" as const,
          bindingSchema: PUSH_DESCRIPTOR,
          installs: [{ installKey: "J1", accountDisplayName: null }],
        },
      ],
    };
    const server = createServer({
      bindings: [MAIN_ONLY, JIRA_ROW],
      descriptors,
    });
    const user = userEvent.setup();
    const client = mount(server, { ...BASE, services: [] });
    await scopeLoaded("Jira");
    await choosePlace(user, "jira", "Repo One");
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "hotfix" } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(screen.getByTestId("triggers-capture-write"));

    server.state.descriptors = { ...linear, failed: ["jira"] };
    const queryKey = botConnectorQueryKeys.descriptors(
      readScope(server.client),
      BOT,
    );
    await act(() => client.invalidateQueries({ queryKey }));
    await screen.findByText("Couldn't load Triggers.");
    expect(screen.getAllByText("Couldn't save")).toHaveLength(1);
    expect(screen.getByTestId("triggers-save-blocked").textContent).toBe(
      "open",
    );
    expect(screen.getByTestId("triggers-writes").textContent).toBe("0");
    expect(screen.queryByText("Discard unavailable edits")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    expect(controlDisabled(screen.getByTestId("bot-trigger-remove-j1"))).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId("triggers-run-captured"));
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.update")).toHaveLength(1),
    );
    expect(single(only(server, "bindings.update")).binding.id).toBe("b1");
    expect(only(server, "bindings.create")).toHaveLength(0);
    await screen.findByRole("button", { name: "Add by hand" });

    const lists = only(server, "bindings.list").length;
    server.state.descriptors = descriptors;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't load Triggers.")).toBeNull(),
    );
    await scopeLoaded("Jira");
    expect(branchInput().value).toBe("hotfix");
    expect(only(server, "bindings.list")).toHaveLength(lists);
  });

  it("drops an edit when the sign-in changes and does not send it", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    expect(saveButton().disabled).toBe(false);

    signIn("user-2");
    act(() => {
      server.client.notify();
    });

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    });
    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("main");
    expect(saveButton().disabled).toBe(true);
    expect(saveGateText()).toBe("open");
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("keeps a chosen scope blocking save until the bindings read settles", async () => {
    let release = (): void => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = createServer({});
    const user = userEvent.setup();
    const { queryClient, rerender } = renderTriggers(server, BASE);
    await scopeLoaded("Linear");
    await choosePlace(user, "linear", "Repo One");
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);
    expect(saveGateText()).toBe("open");

    server.state.listHold = hold;
    act(() => {
      void queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
    });
    expect(placeControl("linear").textContent).toContain("Repo One");

    release();
    server.state.listHold = null;
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(placeControl("linear").textContent).toContain("Repo One");

    server.state.bindingsFailure = { kind: "unavailable" };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    expect(await screen.findByText("Couldn't load Triggers.")).toBeTruthy();
    expect(saveGateText()).toBe("blocked");

    server.state.bindingsFailure = null;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(placeControl("linear").textContent).toContain("Repo One");
    });

    let resume = (): void => undefined;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    server.state.listHold = paused;
    act(() => {
      void queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
    });
    rerender({ ...BASE, services: [JIRA] });
    expect(saveGateText()).toBe("blocked");
    rerender(BASE);
    resume();
    server.state.listHold = null;
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(placeControl("linear").textContent).toContain("Repo One");
  });

  it("clears a held new draft once a settled read no longer shows its card", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, BASE);
    await scopeLoaded("Linear");
    await choosePlace(user, "linear", "Repo One");
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);

    rerender({ ...BASE, services: [JIRA] });

    await waitFor(() => {
      expect(saveGateText()).toBe("open");
    });

    rerender(BASE);
    await screen.findByRole("group", { name: "New Linear trigger" });
    expect(saveButton().disabled).toBe(true);
    expect(placeControl("linear").textContent).not.toContain("Repo One");
  });

  it("keeps a row's edit while options say not connected and still saves the other provider", async () => {
    const server = createServer({ bindings: [MAIN_ONLY, JIRA_ROW] });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, {
      ...BASE,
      services: [LINEAR, JIRA],
    });
    const closeLinear = async (closed: readonly string[]) => {
      server.state.optionsClosed = closed;
      await act(async () => {
        await invalidateOptions(queryClient, server);
      });
    };
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    await closeLinear(["L1"]);

    await screen.findByText("Linear access ended");
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit Linear/ })).toBeNull();
    expect(controlDisabled(screen.getByTestId("bot-trigger-remove-b1"))).toBe(
      false,
    );

    await closeLinear([]);
    await waitFor(() => {
      expect(branchInput().value).toBe("topic");
    });
    await closeLinear(["L1"]);
    await openEdit(user, "Jira, 1 repository");
    fireEvent.change(branchInput(), { target: { value: "hotfix" } });
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: "j1",
      installKey: "J1",
      triggers: [{ kind: "push", parameters: { branch: "hotfix" } }],
    });
    expect(only(server, "bindings.create")).toHaveLength(0);
    expect(only(server, "bindings.remove")).toHaveLength(0);
  });

  it("closes the provider when a later options page says not connected", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      optionsCursor: "next",
      closedOnCursor: ["linear"],
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    await openPlaces(user, "linear");

    await screen.findByText("Linear access ended");
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(controlDisabled(screen.getByTestId("bot-trigger-remove-b1"))).toBe(
      false,
    );
    expect(only(server, "bindings.update")).toHaveLength(0);
    expect(only(server, "options.list").at(-1)?.query.cursor).toBe("next");

    server.state.closedOnCursor = [];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });
    await waitFor(() => {
      expect(
        controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
      ).toBe(false);
    });
    expect(branchInput().value).toBe("topic");
    expect(saveButton().disabled).toBe(false);
  });

  it("does not replay a parameter edit that was put back onto a newer row", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(branchInput().value).toBe("main");
    expect(nothingCanBeSent()).toBe(true);

    server.state.bindings = [
      {
        ...MAIN_ONLY,
        updatedAt: LATER,
        triggers: [{ kind: "push", parameters: { branch: "dev" } }],
      },
    ];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });

    await waitFor(() => {
      expect(branchInput().value).toBe("dev");
    });
    expect(nothingCanBeSent()).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("does not replay a toggle that was put back onto a newer row", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    const checkbox = screen.getByTestId("bot-trigger-kind-b1-push");
    await user.click(checkbox);
    await user.click(checkbox);
    expect(isChecked(screen.getByTestId("bot-trigger-kind-b1-push"))).toBe(
      true,
    );
    expect(nothingCanBeSent()).toBe(true);

    server.state.bindings = [
      {
        ...MAIN_ONLY,
        updatedAt: LATER,
        triggers: [{ kind: "push", parameters: { branch: "dev" } }],
      },
    ];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });

    await waitFor(() => {
      expect(branchInput().value).toBe("dev");
    });
    expect(isChecked(screen.getByTestId("bot-trigger-kind-b1-push"))).toBe(
      true,
    );
    expect(nothingCanBeSent()).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("leaves triggers inactive when the dialog cannot edit", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    mount(server, {
      ...BASE,
      canEdit: false,
    });

    const list = await screen.findByRole("list", { name: "Event triggers" });
    expect(await within(list).findByText("Repo One · Push")).not.toBeNull();
    expect(
      controlDisabled(
        await within(list).findByRole("button", { name: editName("Repo One") }),
      ),
    ).toBe(true);
    expect(
      controlDisabled(
        within(list).getByRole("switch", { name: /^Linear, Repo One/ }),
      ),
    ).toBe(true);
    expect(within(list).queryByRole("textbox", { name: "Branch" })).toBeNull();
    expect(
      controlDisabled(
        within(list).getByRole("button", { name: /^Remove Linear, Repo One/ }),
      ),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Add by hand" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(saveGateText()).toBe("open");
    expect(only(server, "bindings.update")).toHaveLength(0);
  });
});

describe("Triggers scope labels", () => {
  it("shows an option whose label sanitizes to nothing as a count, not its key", async () => {
    const server = createServer({
      options: [{ key: "repo:2", label: "‮ \n\t" }],
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded("Linear");

    await openPlaces(user, "linear");

    expect(
      await screen.findByRole("option", { name: "1 repository" }),
    ).toBeTruthy();
  });

  it("shows a stored scope the loaded page does not list without its key", async () => {
    const missing = { ...MAIN_ONLY, scopeKey: "repo:9" };
    const server = createServer({ bindings: [missing] });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "1 repository");
    await openPlaces(user, "linear");
    await screen.findByRole("option", { name: "Repo One" });

    expect(placeControl("linear").textContent).toBe("1 repository");
    expect(branchInput().value).toBe("main");
  });

  it("shows a stored scope whose label sanitizes to nothing without its key", async () => {
    const server = createServer({
      bindings: [{ ...MAIN_ONLY, scopeKey: "repo:2" }],
      options: [
        { key: "repo:2", label: "‮ \n\t" },
        { key: "repo:1", label: "Repo One" },
      ],
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "1 repository");
    await openPlaces(user, "linear");
    await screen.findByRole("option", { name: "Repo One" });

    expect(placeControl("linear").textContent).toBe("1 repository");
  });
});

describe("Triggers page, save, and conflict races", () => {
  it("ignores a stale later options page after the first page recovers", async () => {
    const first = deferred();
    const second = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      optionsCursor: "next",
      closedOnCursor: ["linear"],
      optionsHolds: [first.promise, second.promise],
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    await openPlaces(user, "linear");
    await waitFor(() => {
      expect(only(server, "options.list")).toHaveLength(2);
    });

    server.state.closedOnCursor = [];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });
    await waitFor(() => {
      expect(
        controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
      ).toBe(false);
    });
    // The open list asks for the next page again, under the new first page.
    await waitFor(() => {
      expect(server.state.optionsHolds).toHaveLength(0);
    });
    server.state.closedOnCursor = ["linear"];

    first.resolve();
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
    ).toBe(false);
    expect(screen.queryByText("Linear access ended")).toBeNull();
    expect(screen.getByText("Loading repositories")).toBeTruthy();

    server.state.closedOnCursor = [];
    second.resolve();
    await waitFor(() => {
      expect(screen.queryByText("Loading repositories")).toBeNull();
    });
    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
    ).toBe(false);
  });

  it("loads the later pages when the place list is open as the first page arrives", async () => {
    const first = deferred();
    const server = createServer({
      optionsHold: first.promise,
      optionsCursor: "next",
      laterOptions: [{ key: "repo:3", label: "Repo Three" }],
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded("Linear");
    await openPlaces(user, "linear");

    first.resolve();

    expect(
      await screen.findByRole("option", { name: "Repo Three" }),
    ).toBeTruthy();
  });

  it("ignores a stale later options page after the client is replaced", async () => {
    const later = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      optionsCursor: "next",
      closedOnCursor: ["linear"],
      optionsHolds: [later.promise],
    });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    await openPlaces(user, "linear");
    await waitFor(() => {
      expect(only(server, "options.list")).toHaveLength(2);
    });

    rerender({ ...BASE, client: server.anotherClient() });
    const edit = await screen.findByRole("button", {
      name: editName("Repo One"),
    });
    later.resolve();
    await act(async () => {
      await Promise.resolve();
    });

    expect(controlDisabled(edit)).toBe(false);
    expect(screen.queryByText("Linear access ended")).toBeNull();
  });

  it("does not send a captured write once the bindings read is unsettled", async () => {
    const held = deferred();
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(screen.getByTestId("triggers-capture-write"));

    server.state.listHold = held.promise;
    act(() => {
      void queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
    });
    fireEvent.click(screen.getByTestId("triggers-run-captured"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(only(server, "bindings.update")).toHaveLength(0);
    expect(only(server, "bindings.create")).toHaveLength(0);
    held.resolve();
    server.state.listHold = null;
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(branchInput().value).toBe("release");
    expect(screen.queryByText("Couldn't save")).toBeNull();
  });

  it("keeps the edit of a removed trigger apart from its row once that is back, because it is a new trigger by then", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.bindings = [];
    await user.click(saveButton());
    await screen.findByRole("group", { name: "New Linear trigger" });

    server.state.bindings = [MAIN_ONLY];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });

    expect(cachedTriggers(queryClient, server)).toEqual(MAIN_ONLY.triggers);
    expect(branchInput().value).toBe("release");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("main");
    expect(nothingCanBeSent()).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it.each([
    {
      name: "Linear disconnects",
      binding: MAIN_ONLY,
      connected: [LINEAR],
      remaining: [LINEAR_DISCONNECTED],
    },
    {
      name: "one GitHub account disconnects and the other remains connected",
      binding: GITHUB_ROW,
      connected: [GITHUB, GITHUB_G2],
      remaining: [GITHUB_G2],
    },
  ])(
    "keeps the edit if $name during a conflict reload",
    async ({ binding, connected, remaining }) => {
      const held = deferred();
      const server = createServer({ bindings: [binding] });
      const user = userEvent.setup();
      const { queryClient, rerender } = renderTriggers(server, {
        ...BASE,
        services: connected,
      });
      const branchId = `bot-trigger-param-${binding.id}-push-branch`;
      await openEdit(user, "Repo One");
      fireEvent.change(screen.getByTestId(branchId), {
        target: { value: "release" },
      });
      server.state.bindings = [];
      server.state.writeFailure = { kind: "stale" };
      server.state.listHold = held.promise;
      await user.click(saveButton());
      await waitFor(() => {
        expect(only(server, "bindings.list")).toHaveLength(2);
      });

      rerender({ ...BASE, services: remaining });
      held.resolve();
      server.state.listHold = null;
      await waitFor(() => {
        const state = queryClient.getQueryState(bindingsKey(server));
        expect(state?.fetchStatus).toBe("idle");
        expect(queryClient.getQueryData(bindingsKey(server))).toEqual({
          op: "bindings.list",
          bindings: [],
          supportsPause: true,
        });
        expect(screen.queryByTestId(branchId)).toBeNull();
      });
      server.state.bindings = [binding];
      server.state.writeFailure = null;
      rerender({ ...BASE, services: connected });
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
      });
      await waitFor(() => {
        expect(branchValue(branchId)).toBe("release");
      });
      expect(saveButton().disabled).toBe(false);
      expect(only(server, "bindings.update")).toHaveLength(1);
      expect(only(server, "bindings.create")).toHaveLength(0);
    },
  );

  it("does not mark the next sign-in when an earlier save fails late", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeHold: held.promise,
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    signIn("user-2");
    act(() => {
      server.client.notify();
    });
    server.state.writeFailure = { kind: "unavailable" };
    held.resolve();
    await act(async () => {
      await held.promise;
      await Promise.resolve();
    });
    await screen.findByRole("button", { name: editName("Repo One") });
    expect(screen.queryByText(/Couldn't save/)).toBeNull();
    expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("main");
    expect(saveButton().disabled).toBe(true);
  });

  it("keeps a new edit when an older save retires after the same sign-in returns", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeHold: held.promise,
    });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    rerender({ ...BASE, bot: BOT_B });
    await screen.findByRole("button", { name: editName("Repo One") });
    rerender(BASE);
    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("main");
    fireEvent.change(branchInput(), { target: { value: "fresh" } });
    expect(saveButton().disabled).toBe(false);

    held.resolve();
    server.state.writeHold = null;
    await act(async () => {
      await held.promise;
      await Promise.resolve();
    });

    expect(branchInput().value).toBe("fresh");
    expect(saveButton().disabled).toBe(false);
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(single(only(server, "bindings.update")).binding.triggers).toEqual([
      { kind: "push", parameters: { branch: "old" } },
    ]);
    expect(screen.queryByText("Couldn't save")).toBeNull();

    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
    });
    expect(only(server, "bindings.update")[1].binding.triggers).toEqual([
      { kind: "push", parameters: { branch: "fresh" } },
    ]);
  });

  it("keeps a newer bindings revision when an older post-commit response arrives", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeAnswerHold: held.promise,
    });
    const user = userEvent.setup();
    const { queryClient, rerender } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(server.state.bindings[0].triggers).toEqual([
      { kind: "push", parameters: { branch: "old" } },
    ]);

    rerender({ ...BASE, bot: BOT_B });
    await screen.findByRole("button", { name: editName("Repo One") });
    rerender(BASE);
    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("old");
    fireEvent.change(branchInput(), { target: { value: "fresh" } });
    server.state.writeAnswerHold = null;
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
      expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
      expect(cachedTriggers(queryClient, server)).toEqual([
        { kind: "push", parameters: { branch: "fresh" } },
      ]);
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });

    held.resolve();
    await act(async () => {
      await held.promise;
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(cachedTriggers(queryClient, server)).toEqual([
      { kind: "push", parameters: { branch: "fresh" } },
    ]);
    expect(only(server, "bindings.update")).toHaveLength(2);
    expect(only(server, "bindings.update")[1].binding.triggers).toEqual([
      { kind: "push", parameters: { branch: "fresh" } },
    ]);
    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("fresh");
  });

  it("keeps a newer read from the same millisecond when an older post-commit response arrives", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => {
      clock.mockRestore();
    });
    const held = deferred();
    const refresh = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeAnswerHold: held.promise,
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    const newer: ConnectorBindingWrite["triggers"] = [
      { kind: "push", parameters: { branch: "newer" } },
    ];
    server.state.bindings = server.state.bindings.map((row) => ({
      ...row,
      triggers: newer,
    }));
    await act(() =>
      queryClient.refetchQueries({
        queryKey: bindingsKey(server),
        exact: true,
      }),
    );
    expect(cachedTriggers(queryClient, server)).toEqual(newer);

    const reads = only(server, "bindings.list").length;
    server.state.listHold = refresh.promise;
    server.state.writeAnswerHold = null;
    held.resolve();
    await waitFor(() => {
      expect(only(server, "bindings.list").length).toBeGreaterThan(reads);
    });
    expect(cachedTriggers(queryClient, server)).toEqual(newer);

    server.state.listHold = null;
    refresh.resolve();
    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });
    expect(cachedTriggers(queryClient, server)).toEqual(newer);
    expect(only(server, "bindings.update")).toHaveLength(1);
  });

  it("rereads a write the server took after its view moved on and a fresh read came back without it", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeHold: held.promise,
    });
    const user = userEvent.setup();
    const { queryClient, rerender } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    const main = [{ kind: "push", parameters: { branch: "main" } }];
    expect(server.state.bindings[0].triggers).toEqual(main);
    const sawCount = queryClient.getQueryState(
      bindingsKey(server),
    )?.dataUpdateCount;

    rerender({ ...BASE, bot: BOT_B });
    await screen.findByRole("button", { name: editName("Repo One") });
    rerender(BASE);
    await waitFor(() => {
      const state = queryClient.getQueryState(bindingsKey(server));
      expect(state?.dataUpdateCount).toBeGreaterThan(sawCount ?? 0);
      expect(state?.fetchStatus).toBe("idle");
    });
    expect(cachedTriggers(queryClient, server)).toEqual(main);

    server.state.writeHold = null;
    held.resolve();

    const old = [{ kind: "push", parameters: { branch: "old" } }];
    await waitFor(() => {
      expect(cachedTriggers(queryClient, server)).toEqual(old);
    });
    await openEdit(user, "Repo One");
    expect(branchInput().value).toBe("old");
    expect(server.state.bindings[0].triggers).toEqual(old);
    expect(only(server, "bindings.update")).toHaveLength(1);
  });

  it("keeps Save usable when another Triggers view mounts during a save", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeAnswerHold: held.promise,
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    render(triggerTree(queryClient, server, BASE));
    const [first, second] = screen.getAllByTestId("bot-triggers");
    await within(second).findByRole("button", { name: editName("Repo One") });
    server.state.writeAnswerHold = null;
    held.resolve();

    await waitFor(() => {
      expect(screen.queryAllByTestId("bot-triggers-save-spinner")).toHaveLength(
        0,
      );
      expect(cachedTriggers(queryClient, server)).toEqual([
        { kind: "push", parameters: { branch: "old" } },
      ]);
    });
    await user.click(
      await within(first).findByRole("button", { name: editName("Repo One") }),
    );
    fireEvent.change(within(first).getByRole("textbox", { name: "Branch" }), {
      target: { value: "again" },
    });
    const firstSave = within(first).getByRole("button", { name: "Save" });
    await waitFor(() => {
      expect(firstSave).toHaveProperty("disabled", false);
    });
    await user.click(firstSave);
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
    });
    expect(only(server, "bindings.update")[1].binding.triggers).toEqual([
      { kind: "push", parameters: { branch: "again" } },
    ]);
  });

  it("retires a held options page when the scope returns to a cached first page", async () => {
    const later = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      optionsCursor: "next",
      closedOnCursor: ["linear"],
      optionsHolds: [later.promise],
    });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, BASE);
    await openEdit(user, "Repo One");
    await openPlaces(user, "linear");
    await waitFor(() => {
      expect(only(server, "options.list")).toHaveLength(2);
    });

    rerender({
      ...BASE,
      services: [
        {
          ...LINEAR,
          descriptor: { ...PUSH_DESCRIPTOR, scopeKinds: ["org"] },
        },
      ],
    });
    await waitFor(() => {
      expect(
        only(server, "options.list").some(
          (request) => request.query.scopeKind === "org",
        ),
      ).toBe(true);
    });
    // The open list asks for the next page again under the cached first one,
    // which is answered before the held one is let go as a refusal.
    server.state.closedOnCursor = [];
    rerender(BASE);
    await waitFor(() => {
      expect(
        only(server, "options.list").filter(
          (request) => request.query.cursor === "next",
        ),
      ).toHaveLength(2);
    });
    server.state.closedOnCursor = ["linear"];

    later.resolve();
    await act(async () => {
      await later.promise;
      await Promise.resolve();
    });

    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
    ).toBe(false);
    expect(screen.queryByText("Linear access ended")).toBeNull();
    expect(branchInput().disabled).toBe(false);
  });
});
