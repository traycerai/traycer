/**
 * The Triggers section held across sign-in, disconnect and undo, its scope
 * labels, its page, save and conflict races, and its webhook. Over a fake
 * connector client (`bot-triggers-test-support.tsx`).
 */
import {
  act,
  cleanup,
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
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import {
  BOT,
  BOT_B,
  WEBHOOK_INSTALL,
  WEBHOOK_URL,
  WEBHOOK_KEY,
  LATER,
  PUSH_DESCRIPTOR,
  LINEAR,
  LINEAR_DISCONNECTED,
  WEBHOOK,
  GITHUB,
  GITHUB_G2,
  JIRA,
  MAIN_ONLY,
  SECOND,
  GITHUB_ROW,
  JIRA_ROW,
  moveIdentity,
  createServer,
  readScope,
  bindingsKey,
  linearDescriptors,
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
  openEdit,
  openPlaces,
  placeControl,
  saveButton,
  branchInput,
  isChecked,
  branchValue,
  controlDisabled,
  openService,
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
    expect(saveGateText()).toBe("open");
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
    rerender({ ...BASE, services: [WEBHOOK] });
    await waitFor(() => {
      expect(screen.getByText("Webhook")).toBeTruthy();
    });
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

    rerender({ ...BASE, services: [WEBHOOK] });

    await screen.findByText("Webhook");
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

    await screen.findByTestId("bot-trigger-connectors-linear");
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    // With the list closed to it, a row names its place by key.
    expect(
      controlDisabled(
        await screen.findByRole("button", { name: "Edit repo:1" }),
      ),
    ).toBe(true);
    expect(controlDisabled(screen.getByTestId("bot-trigger-remove-b1"))).toBe(
      true,
    );

    await closeLinear([]);
    await waitFor(() => {
      expect(branchInput().value).toBe("topic");
    });
    await closeLinear(["L1"]);
    await openEdit(user, "repo:9");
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

    await screen.findByTestId("bot-trigger-connectors-linear");
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    // With the list closed to it, a row names its place by key.
    expect(
      controlDisabled(
        await screen.findByRole("button", { name: "Edit repo:1" }),
      ),
    ).toBe(true);
    expect(controlDisabled(screen.getByTestId("bot-trigger-remove-b1"))).toBe(
      true,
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
    expect(saveButton().disabled).toBe(true);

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
    expect(saveButton().disabled).toBe(true);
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
    expect(saveButton().disabled).toBe(true);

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
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("leaves triggers inactive when the dialog cannot edit", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    mount(server, {
      ...BASE,
      canEdit: false,
    });

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(within(service).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(
        await within(service).findByRole("button", { name: "Edit Repo One" }),
      ),
    ).toBe(true);
    expect(
      within(service).queryByRole("textbox", { name: "Branch" }),
    ).toBeNull();
    expect(
      controlDisabled(
        within(service).getByRole("button", { name: "Remove Repo One" }),
      ),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(saveGateText()).toBe("open");
    expect(only(server, "bindings.update")).toHaveLength(0);
  });
});

describe("Triggers scope labels", () => {
  it("shows an option whose label sanitizes to nothing as its key", async () => {
    const server = createServer({
      options: [{ key: "repo:2", label: "‮ \n\t" }],
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded("Linear");

    await openPlaces(user, "linear");

    expect(await screen.findByRole("option", { name: "repo:2" })).toBeTruthy();
  });

  it("shows a stored scope the loaded page does not list by its key", async () => {
    const missing = { ...MAIN_ONLY, scopeKey: "repo:9" };
    const server = createServer({ bindings: [missing] });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "repo:9");
    await openPlaces(user, "linear");
    await screen.findByRole("option", { name: "Repo One" });

    expect(placeControl("linear").textContent).toBe("repo:9");
    expect(branchInput().value).toBe("main");
  });

  it("shows a stored scope whose label sanitizes to nothing by its key", async () => {
    const server = createServer({
      bindings: [{ ...MAIN_ONLY, scopeKey: "repo:2" }],
      options: [
        { key: "repo:2", label: "‮ \n\t" },
        { key: "repo:1", label: "Repo One" },
      ],
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await openEdit(user, "repo:2");
    await openPlaces(user, "linear");
    await screen.findByRole("option", { name: "Repo One" });

    expect(placeControl("linear").textContent).toBe("repo:2");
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
    expect(screen.queryByTestId("bot-trigger-connectors-linear")).toBeNull();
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
    const edit = await screen.findByRole("button", { name: "Edit Repo One" });
    later.resolve();
    await act(async () => {
      await Promise.resolve();
    });

    expect(controlDisabled(edit)).toBe(false);
    expect(screen.queryByTestId("bot-trigger-connectors-linear")).toBeNull();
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
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();
  });

  it("stops before creating when a removal lands on an invalidated list with no fetch in flight", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: held.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));
    await openService("Linear");
    await choosePlace(user, "linear", "Repo One");
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "replacement" } });
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.remove")).toHaveLength(1),
    );

    const queryKey = bindingsKey(server);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey, refetchType: "none" });
    });
    expect(queryClient.getQueryState(queryKey)).toMatchObject({
      status: "success",
      isInvalidated: true,
      fetchStatus: "idle",
    });
    const reads = only(server, "bindings.list").length;
    held.resolve();
    await waitFor(() => {
      expect(only(server, "bindings.list").length).toBeGreaterThan(reads);
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });
    expect(only(server, "bindings.create")).toHaveLength(0);
    expect(branchInput().value).toBe("replacement");
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.create")).toMatchObject([
        {
          binding: {
            triggers: [{ kind: "push", parameters: { branch: "replacement" } }],
          },
        },
      ]);
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });
    expect(only(server, "bindings.remove")).toHaveLength(1);
  });

  it("does not send a later update after bindings leave the settled state", async () => {
    const removeHeld = deferred();
    const listHeld = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: removeHeld.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));
    await openEdit(user, "Repo Two");
    fireEvent.change(screen.getByTestId("bot-trigger-param-b2-push-branch"), {
      target: { value: "topic" },
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });

    server.state.listHold = listHeld.promise;
    act(() => {
      void queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(only(server, "bindings.list").length).toBeGreaterThan(1);
    });
    removeHeld.resolve();
    server.state.removeHold = null;
    await act(async () => {
      await Promise.resolve();
    });

    expect(only(server, "bindings.update")).toHaveLength(0);
    expect(screen.queryByText("Couldn't save")).toBeNull();
    listHeld.resolve();
    server.state.listHold = null;
    await waitFor(() => {
      expect(branchValue("bot-trigger-param-b2-push-branch")).toBe("topic");
    });
  });

  it("rereads a landed update when a read from before it was still in flight and the next edit stops", async () => {
    const write = deferred();
    const staleRead = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      writeHold: write.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await user.click(
      await screen.findByRole("switch", { name: "Pause Repo Two" }),
    );
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    const reads = only(server, "bindings.list").length;
    server.state.listAnswerHold = staleRead.promise;
    act(() => {
      void queryClient.refetchQueries({
        queryKey: bindingsKey(server),
        exact: true,
      });
    });
    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(reads + 1);
    });
    server.state.writeHold = null;
    write.resolve();
    await waitFor(() => {
      expect(server.state.bindings[0].triggers).toEqual([
        { kind: "push", parameters: { branch: "release" } },
      ]);
    });

    server.state.listAnswerHold = null;
    staleRead.resolve();
    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(queryClient.getQueryState(bindingsKey(server))?.fetchStatus).toBe(
        "idle",
      );
    });

    expect(cachedTriggers(queryClient, server)).toEqual([
      { kind: "push", parameters: { branch: "release" } },
    ]);
    expect(
      screen.getByRole("switch", { name: "Resume Repo Two" }),
    ).toBeTruthy();
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(only(server, "bindings.state")).toHaveLength(0);
  });

  it("forgets an edit once a settled conflict reload shows its row gone", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await openEdit(user, "Repo One");
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.bindings = [];
    server.state.writeFailure = { kind: "stale" };

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
      expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    });
    server.state.bindings = [MAIN_ONLY];
    server.state.writeFailure = null;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });

    await waitFor(() => {
      expect(branchInput().value).toBe("main");
    });
    expect(saveButton().disabled).toBe(true);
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
    await screen.findByRole("button", { name: "Edit Repo One" });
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
    await screen.findByRole("button", { name: "Edit Repo One" });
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
    await screen.findByRole("button", { name: "Edit Repo One" });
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
    await screen.findByRole("button", { name: "Edit Repo One" });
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
    await within(second).findByRole("button", { name: "Edit Repo One" });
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
      await within(first).findByRole("button", { name: "Edit Repo One" }),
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
    expect(screen.queryByTestId("bot-trigger-connectors-linear")).toBeNull();
    expect(branchInput().disabled).toBe(false);
  });
});

describe("Triggers webhook", () => {
  it.each(["replacement", "removal"] as const)(
    "keeps Copy Key on first advertisement and retires it on descriptor %s",
    async (change) => {
      const server = createServer({});
      const { rerender } = renderTriggers(server, {
        ...BASE,
        services: [WEBHOOK],
      });
      await userEvent.click(await screen.findByTestId("bot-webhook-create"));
      await screen.findByRole("button", { name: "Copy Key" });

      const installed = {
        ...WEBHOOK,
        connected: true,
        installKey: WEBHOOK_INSTALL,
      };
      rerender({ ...BASE, services: [installed] });
      expect(screen.queryByRole("button", { name: "Copy Key" })).not.toBeNull();

      // Descriptors can move before the address read catches up.
      const next =
        change === "removal"
          ? WEBHOOK
          : { ...installed, installKey: "replacement" };
      rerender({ ...BASE, services: [next] });
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
      rerender({ ...BASE, services: [installed] });
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    },
  );

  it.each(["bot", "viewer", "session", "removal"] as const)(
    "releases Save while waiting for the first advertisement on %s change",
    async (change) => {
      const server = createServer({});
      const options = {
        ...BASE,
        services: [{ ...WEBHOOK, connected: true, installKey: "previous" }],
      };
      const { queryClient, rerender } = renderTriggers(server, options);
      await userEvent.click(await screen.findByTestId("bot-webhook-create"));
      await screen.findByRole("button", { name: "Copy URL" });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(saveGateText()).toBe("blocked");
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();

      if (change === "bot") rerender({ ...options, bot: BOT_B });
      if (change === "viewer") signIn("user-2");
      if (change === "session") {
        act(() => {
          moveIdentity(null);
          moveIdentity("user-1");
          server.client.notify();
        });
      }
      if (change === "removal") {
        await userEvent.click(screen.getByTestId("bot-webhook-remove"));
        await screen.findByTestId("bot-webhook-create");
      }
      await waitFor(() => expect(saveGateText()).toBe("open"));
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    },
  );

  it("resets URL copy feedback when the address changes to another install", async () => {
    const user = userEvent.setup();
    const server = createServer({
      webhook: { installKey: WEBHOOK_INSTALL, url: WEBHOOK_URL },
    });
    const queryClient = mount(server, { ...BASE, services: [WEBHOOK] });
    const copy = await screen.findByRole("button", { name: "Copy URL" });
    await user.click(copy);
    await waitFor(() => expect(copy.textContent).toBe("Copied"));

    const url = "https://events.example.test/webhooks/replacement";
    server.state.webhook = { installKey: "replacement", url };
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: botConnectorQueryKeys.webhook(readScope(server.client), BOT),
      });
    });
    await screen.findByText(url);
    const replacement = screen.getByRole("button", { name: "Copy URL" });
    expect(replacement.textContent).toBe("Copy");
  });

  it("does not restore the key when a stale address follows a read with no webhook", async () => {
    const server = createServer({});
    const queryClient = mount(server, { ...BASE, services: [WEBHOOK] });
    await userEvent.click(await screen.findByTestId("bot-webhook-create"));
    await screen.findByRole("button", { name: "Copy Key" });
    const address = server.state.webhook;
    const queryKey = botConnectorQueryKeys.webhook(
      readScope(server.client),
      BOT,
    );

    server.state.webhook = null;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey });
    });
    await screen.findByTestId("bot-webhook-create");
    server.state.webhook = address;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey });
    });
    await screen.findByRole("button", { name: "Copy URL" });
    expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
  });

  it.each(["bot", "viewer", "client", "session"] as const)(
    "drops the issued view when the %s changes even with cached reads for the same install",
    async (change) => {
      const server = createServer({});
      const options = { ...BASE, services: [WEBHOOK] };
      const { queryClient, rerender } = renderTriggers(server, options);
      await userEvent.click(await screen.findByTestId("bot-webhook-create"));
      await screen.findByRole("button", { name: "Copy Key" });

      // With a warm destination the card never unmounts for a loading screen.
      const bot = change === "bot" ? BOT_B : BOT;
      const client =
        change === "client" ? server.anotherClient() : server.client;
      act(() => {
        if (change === "viewer") signIn("user-2");
        if (change === "session") {
          moveIdentity(null);
          moveIdentity("user-1");
          client.notify();
        }
        const scope = readScope(client);
        queryClient.setQueryData(botConnectorQueryKeys.bindings(scope, bot), {
          op: "bindings.list",
          bindings: [],
          supportsPause: true,
        });
        queryClient.setQueryData(
          botConnectorQueryKeys.webhook(scope, bot),
          server.state.webhook,
        );
        rerender({ ...options, bot, client });
      });
      expect(screen.getByRole("button", { name: "Copy URL" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    },
  );

  it("creates the bot's webhook, shows its URL and the key only as created, and removes it", async () => {
    const writeText = vi.fn((_value: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });
    const server = createServer({});
    mount(server, { ...BASE, services: [WEBHOOK] });

    await userEvent.click(await screen.findByTestId("bot-webhook-create"));

    expect(only(server, "webhook.create")).toEqual([
      { op: "webhook.create", bot: BOT },
    ]);
    expect((await screen.findByTestId("bot-webhook-url")).textContent).toBe(
      WEBHOOK_URL,
    );
    expect(screen.getByTestId("bot-webhook-key").textContent).toBe(WEBHOOK_KEY);
    await userEvent.click(screen.getByRole("button", { name: "Copy Key" }));
    expect(writeText).toHaveBeenCalledWith(WEBHOOK_KEY);

    cleanup();
    mount(server, { ...BASE, services: [WEBHOOK] });
    expect((await screen.findByTestId("bot-webhook-url")).textContent).toBe(
      WEBHOOK_URL,
    );
    expect(screen.queryByTestId("bot-webhook-key")).toBeNull();

    await userEvent.click(screen.getByTestId("bot-webhook-remove"));

    expect(only(server, "webhook.remove")).toEqual([
      { op: "webhook.remove", bot: BOT },
    ]);
    await screen.findByTestId("bot-webhook-create");
    expect(screen.queryByTestId("bot-webhook-url")).toBeNull();
  });
});
