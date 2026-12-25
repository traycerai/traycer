import {
  BASE_PATH,
  FAILED_DELIVERY,
  REMOVE_KEY,
  REQUEST_LIMIT_MS,
  advance,
  holdClock,
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_EXTRA_ID,
  VERSION_1_ID,
  VERSION_2_ID,
  createRoleStore,
  drawn,
  editFirstPattern,
  environmentRow,
  holdLists,
  liveNames,
  makeSecret,
  mountSecretsPage,
  navigateToSettingsSectionMock,
  pollList,
  rowOf,
  saveLimits,
  secretRequests,
  servingComputer,
  setRoleUnknown,
  settled,
} from "./secrets-page-environment-test-support";
import {
  OTHER,
  STRIPE,
  THIRD,
  boxOf,
  confirmButton,
  holdRemoves,
  isChecked,
  mountBulk,
  openConfirmation,
  removeSelected,
  rowAlert,
  selectedLine,
  tick,
} from "./secrets-bulk-remove-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  authnAnswer,
  controlTeamSignIn,
  personalPoolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  mcpServer,
  openLimitsEditor,
  openRowMenuAction,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";

const noDialog = (): void => {
  expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
};

const removeRequests = (requests: readonly string[]): string[] =>
  requests.filter((request) => request === "POST /remove");

describe("the confirmation over the selected secrets", () => {
  it("says of one key what its own Remove says", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    state.connectors = [mcpServer("Linear", SECRET_1_ID)];
    await openRowMenuAction(user, rowOf("STRIPE_KEY"), "secret-row-remove");
    const impact = (await screen.findByTestId("secret-remove-impact"))
      .textContent;
    const usedBy = (await screen.findByTestId("secret-remove-used-by"))
      .textContent;
    await user.click(screen.getByTestId("secret-remove-cancel"));
    await settled(harness);

    await tick(user, "STRIPE_KEY");
    const dialog = await openConfirmation(user);

    expect(
      within(dialog).getByRole("heading", { name: "Remove STRIPE_KEY?" }),
    ).toBeTruthy();
    expect(within(dialog).getByText(impact).textContent).toBe(impact);
    await waitFor(() => {
      expect(
        within(dialog).getByTestId("secrets-remove-used-by").textContent,
      ).toBe(usedBy);
    });
  });

  it("puts each type's cost over its own keys, and names the connectors with a way to them", async () => {
    const user = userEvent.setup();
    const fixed = (secretId: string, name: string) =>
      makeSecret({ secretId, name, accessMode: "fixed" });
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [
        STRIPE,
        fixed(SECRET_2_ID, "FIXED_A"),
        fixed(SECRET_EXTRA_ID, "FIXED_B"),
      ],
      capabilities: { bulkRemove: { max: 100 } },
      setup: (state) => {
        state.connectors = [
          mcpServer("Linear", SECRET_1_ID),
          mcpServer("Notion", SECRET_2_ID),
          mcpServer("Sentry", SECRET_EXTRA_ID),
        ];
      },
    });
    await environmentRow("STRIPE_KEY");
    await settled(harness);
    await tick(user, "STRIPE_KEY", "FIXED_A", "FIXED_B");

    const dialog = await openConfirmation(user);

    const environment =
      "All sandboxes in Personal will lose access, and this can’t be undone.";
    const fixedLine =
      "Sandboxes using these keys will lose access, and this can’t be undone.";
    const text = dialog.textContent;
    const order = [
      environment,
      "STRIPE_KEY",
      fixedLine,
      "FIXED_A",
      "FIXED_B",
    ].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(
      within(dialog)
        .getAllByRole("list")
        .map((list) =>
          within(list)
            .getAllByRole("listitem")
            .map((item) => item.textContent),
        ),
    ).toEqual([["STRIPE_KEY"], ["FIXED_A", "FIXED_B"]]);
    const usedBy = within(dialog).getByTestId("secrets-remove-used-by");
    await waitFor(() => {
      expect(usedBy.textContent).toBe(
        "Linear and 2 more connectors will lose their keys. Pick others on Connectors.",
      );
    });

    await user.click(
      within(usedBy).getByRole("button", { name: "Connectors" }),
    );

    noDialog();
    expect(navigateToSettingsSectionMock.mock.calls).toEqual([["mcp-servers"]]);
  });

  it("keeps the names and versions it opened with through a list refresh", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER, THIRD],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY", "THIRD_KEY");
    const dialog = await openConfirmation(user);
    const names = (): Array<string | null> =>
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent);

    state.secrets = [
      { ...STRIPE, versionId: VERSION_2_ID },
      { ...OTHER, name: "RENAMED_KEY" },
    ];
    await act(() => pollList(harness));
    await environmentRow("RENAMED_KEY");
    await settled(harness);

    expect(names()).toEqual(["STRIPE_KEY", "OTHER_KEY", "THIRD_KEY"]);
    await user.click(confirmButton());
    await waitFor(() => {
      expect(state.removeBodies).toEqual([
        [
          { secretId: SECRET_1_ID, versionId: VERSION_1_ID },
          { secretId: SECRET_2_ID, versionId: VERSION_1_ID },
          { secretId: SECRET_EXTRA_ID, versionId: VERSION_1_ID },
        ],
      ]);
    });
  });

  it("closes when edit rights are lost, and leaves nothing selected when they return", async () => {
    const user = userEvent.setup();
    const roleStore = createRoleStore();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore,
    });
    await tick(user, "STRIPE_KEY");
    await openConfirmation(user);

    setRoleUnknown(roleStore, true);
    await waitFor(noDialog);
    setRoleUnknown(roleStore, false);
    await settled(harness);
    await drawn();

    noDialog();
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(false);
    expect(selectedLine()).toBeNull();
    expect(removeRequests(secretRequests(harness))).toEqual([]);
  });

  it("sends nothing when edit rights are lost between the press and the send", async () => {
    const user = userEvent.setup();
    const roleStore = createRoleStore();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore,
    });
    await tick(user, "STRIPE_KEY");
    await openConfirmation(user);

    act(() => {
      confirmButton().click();
      setRoleUnknown(roleStore, true);
    });
    await settled(harness);
    await drawn();

    expect(removeRequests(secretRequests(harness))).toEqual([]);
  });

  it("sends nothing when the cloud verdict is lost between the press and the send", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    await openConfirmation(user);

    act(() => {
      confirmButton().click();
      useAuthStore.setState({ status: "unverified" });
    });
    await settled(harness);
    await drawn();

    expect(removeRequests(secretRequests(harness))).toEqual([]);
    expect(rowOf("STRIPE_KEY").textContent).not.toContain("Removing");
  });

  it("leaves every key with why when it could not start", async () => {
    const user = userEvent.setup();
    const { harness, remount } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 1,
      roleStore: undefined,
    });
    const signIn = controlTeamSignIn(harness);
    remount();
    await environmentRow("STRIPE_KEY");
    await settled(harness);
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    await openConfirmation(user);

    act(() => {
      confirmButton().click();
      signIn.reenter();
    });
    await settled(harness);
    await drawn();

    expect(removeRequests(secretRequests(harness))).toEqual([]);
    expect(selectedLine()).toBe("2 selected");
    for (const name of ["STRIPE_KEY", "OTHER_KEY"]) {
      expect(rowAlert(name)).toBe("That didn't go through.");
    }
  });

  it("sends once for two presses made before anything is drawn", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    await openConfirmation(user);
    const button = confirmButton();

    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => {
      expect(liveNames()).toEqual(["OTHER_KEY"]);
    });
    await settled(harness);

    expect(removeRequests(secretRequests(harness))).toHaveLength(1);
  });

  it("keeps the selection on Cancel", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    await openConfirmation(user);

    await user.click(screen.getByTestId("confirm-cancel"));

    noDialog();
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    expect(selectedLine()).toBe("1 selected");
    expect(removeRequests(secretRequests(harness))).toEqual([]);
  });
});

describe("removing more keys than one request takes", () => {
  it("sends them in order, the next only after an answer, and hands each request over", async () => {
    const user = userEvent.setup();
    servingComputer.serves = true;
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER, THIRD],
      max: 2,
      roleStore: undefined,
    });
    await tick(user, "THIRD_KEY", "OTHER_KEY", "STRIPE_KEY");
    const held = holdRemoves(harness);
    const bodies = (): unknown[] =>
      harness.cloudRequests
        .filter(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname === `${BASE_PATH}/remove`,
        )
        .map((request) => request.body);

    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });
    noDialog();
    expect(bodies()).toHaveLength(1);
    const lists = holdLists(harness);
    held[0]();
    // The list's re-read after the first answer is out, and unanswered.
    await waitFor(() => {
      expect(lists).toHaveLength(1);
    });
    await drawn();
    expect(held).toHaveLength(1);
    lists[0]();
    await waitFor(() => {
      expect(held).toHaveLength(2);
    });
    noDialog();
    held[1]();
    await waitFor(() => {
      expect(lists).toHaveLength(2);
    });
    lists[1]();
    await waitFor(() => {
      expect(liveNames()).toEqual([]);
    });
    await settled(harness);

    expect(bodies()).toEqual([
      {
        secrets: [
          { secretId: SECRET_1_ID, versionId: VERSION_1_ID },
          { secretId: SECRET_2_ID, versionId: VERSION_1_ID },
        ],
      },
      { secrets: [{ secretId: SECRET_EXTRA_ID, versionId: VERSION_1_ID }] },
    ]);
    expect(state.readNowReceived).toBe(2);
  });

  it("sends the next only after the read that settles a lost answer", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 1,
      roleStore: undefined,
    });
    const answer = harness.cloudResponses.get(REMOVE_KEY);
    if (answer === undefined) throw new Error("No bulk Remove handler");
    let requests = 0;
    harness.cloudResponses.set(REMOVE_KEY, (request) => {
      requests += 1;
      return requests === 1
        ? new Promise<never>(() => undefined)
        : answer(request);
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    await openConfirmation(user);
    const lists = holdLists(harness);
    holdClock();
    fireEvent.click(confirmButton());
    await advance(REQUEST_LIMIT_MS);

    expect(lists).toHaveLength(1);
    expect(requests).toBe(1);
    lists[0]();
    await advance(0);
    expect(requests).toBe(2);
    lists[1]();
    await advance(0);

    expect(liveNames()).toEqual(["STRIPE_KEY"]);
    expect(rowAlert("STRIPE_KEY")).toBe(
      "Couldn't confirm STRIPE_KEY was removed. Try again.",
    );
    expect(state.removeBodies).toEqual([
      [{ secretId: SECRET_2_ID, versionId: VERSION_1_ID }],
    ]);
  });

  it("keeps the keys of a refused request selected with why, and still sends the next", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER, THIRD],
      max: 2,
      roleStore: undefined,
    });
    const answer = harness.cloudResponses.get(REMOVE_KEY);
    if (answer === undefined) throw new Error("No bulk Remove handler");
    let requests = 0;
    harness.cloudResponses.set(REMOVE_KEY, (request) => {
      requests += 1;
      return requests === 1
        ? authnAnswer(403, { code: "forbidden", error: "Forbidden" })
        : answer(request);
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY", "THIRD_KEY");
    const before = secretRequests(harness).length;

    await removeSelected(user);
    await waitFor(() => {
      expect(liveNames()).toEqual(["STRIPE_KEY", "OTHER_KEY"]);
    });
    await settled(harness);
    await drawn();

    // A refusal changed nothing, so the next one waits for no list.
    expect(secretRequests(harness).slice(before, before + 2)).toEqual([
      "POST /remove",
      "POST /remove",
    ]);
    expect(requests).toBe(2);
    expect(state.removeBodies).toHaveLength(1);
    expect(selectedLine()).toBe("2 selected");
    for (const name of ["STRIPE_KEY", "OTHER_KEY"]) {
      expect(rowAlert(name)).toBe("This change needs permission.");
    }
  });

  it("sends no further request once edit rights are lost", async () => {
    const user = userEvent.setup();
    const roleStore = createRoleStore();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 1,
      roleStore,
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    const held = holdRemoves(harness);
    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    setRoleUnknown(roleStore, true);
    held[0]();
    await waitFor(() => {
      expect(liveNames()).toEqual(["OTHER_KEY"]);
    });
    await settled(harness);

    expect(held).toHaveLength(1);
  });
});

describe("while the selected secrets are being removed", () => {
  it("locks each sent row, and lets another be selected for later", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER, THIRD],
      max: 100,
      roleStore: undefined,
    });
    state.delivery = FAILED_DELIVERY;
    await saveLimits(user, rowOf("OTHER_KEY"), "api.other.example");
    await settled(harness);
    expect(
      within(rowOf("OTHER_KEY")).getByTestId("secret-row-delivery-retry"),
    ).toBeTruthy();
    const panel = await openLimitsEditor(user, rowOf("STRIPE_KEY"));
    await editFirstPattern(user, panel, "api.stripe.example");
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    const held = holdRemoves(harness);
    const puts = state.putBodies.length;

    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    for (const name of ["STRIPE_KEY", "OTHER_KEY"]) {
      const row = rowOf(name);
      expect(row.textContent).toContain("Removing");
      expect(boxOf(name).getAttribute("aria-disabled")).toBe("true");
      expect(
        within(row)
          .getByTestId("secret-row-menu")
          .getAttribute("aria-disabled"),
      ).toBe("true");
    }
    // The name can't close the panel its row has open.
    await user.click(
      within(rowOf("STRIPE_KEY")).getByTestId("secret-row-name"),
    );
    expect(panel.isConnected).toBe(true);
    // "Removing" takes the state slot Retry was drawn in.
    expect(screen.queryByTestId("secret-row-delivery-retry")).toBeNull();
    await user.click(within(panel).getByTestId("secret-access-save"));
    expect(state.putBodies).toHaveLength(puts);

    await tick(user, "THIRD_KEY");
    expect(selectedLine()).toBe("1 selected");
    const next = screen.getByTestId("secrets-selection-remove");
    expect(next.getAttribute("aria-disabled")).toBe("true");
    await user.click(next);
    noDialog();

    held[0]();
    await waitFor(() => {
      expect(liveNames()).toEqual(["THIRD_KEY"]);
    });
    await settled(harness);

    expect(isChecked(boxOf("THIRD_KEY"))).toBe(true);
    expect(held).toHaveLength(1);
  });

  it("keeps the removed rows until the list's re-read answers, then drops them and the bar", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    const lists = holdLists(harness);

    await removeSelected(user);
    await waitFor(() => {
      expect(lists).toHaveLength(1);
    });
    await drawn();
    expect(rowOf("STRIPE_KEY").textContent).toContain("Removing");

    lists[0]();
    await waitFor(() => {
      expect(liveNames()).toEqual([]);
    });
    expect(screen.queryByTestId("secrets-selection-bar")).toBeNull();
  });
});

describe("a key the server did not remove", () => {
  it("keeps a key whose value changed selected with why, and removes its new version next", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    await openConfirmation(user);
    state.secrets = [{ ...STRIPE, versionId: VERSION_2_ID }, OTHER];
    await user.click(confirmButton());
    await waitFor(() => {
      expect(rowAlert("STRIPE_KEY")).toBe("Not removed: its value changed.");
    });
    await settled(harness);
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);

    // A panel draws over the line; closing it shows whether the line was kept.
    await openRowMenuAction(user, rowOf("STRIPE_KEY"), "secret-row-remove");
    await user.click(await screen.findByTestId("secret-remove-cancel"));

    expect(rowAlert("STRIPE_KEY")).toBeNull();
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    await removeSelected(user);
    await waitFor(() => {
      expect(liveNames()).toEqual(["OTHER_KEY"]);
    });
    expect(state.removeBodies[1]).toEqual([
      { secretId: SECRET_1_ID, versionId: VERSION_2_ID },
    ]);
  });

  it.each([
    { action: "secret-row-replace", panel: "secret-row-replace-panel" },
    { action: "secret-row-domain-limits", panel: "secret-row-access-panel" },
    { action: "secret-row-remove", panel: "secret-row-delete-panel" },
  ] as const)(
    "says why over the $panel its row has open",
    async ({ action, panel }) => {
      const user = userEvent.setup();
      const { harness, state } = await mountBulk({
        secrets: [STRIPE, OTHER],
        max: 100,
        roleStore: undefined,
      });
      await openRowMenuAction(user, rowOf("STRIPE_KEY"), action);
      const opened = await within(rowOf("STRIPE_KEY")).findByTestId(panel);
      await settled(harness);
      await tick(user, "STRIPE_KEY");
      await openConfirmation(user);
      state.secrets = [{ ...STRIPE, versionId: VERSION_2_ID }, OTHER];

      await user.click(confirmButton());

      expect(
        await within(opened).findByText("Not removed: its value changed."),
      ).toBeTruthy();
      expect(opened.isConnected).toBe(true);
      expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
      await settled(harness);
    },
  );

  it("says of a refused code what the key's own Remove says of it", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    state.destroyRefused = true;
    await openRowMenuAction(user, rowOf("OTHER_KEY"), "secret-row-remove");
    await user.click(await screen.findByTestId("secret-remove-confirm"));
    const own = (await screen.findByTestId("secret-remove-error")).textContent;
    await settled(harness);
    state.removeOutcomes.set(SECRET_1_ID, {
      outcome: "refused",
      code: "version_current",
    });
    await tick(user, "STRIPE_KEY");

    await removeSelected(user);

    await waitFor(() => {
      expect(rowAlert("STRIPE_KEY")).toBe(own);
    });
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
  });

  it("says a key not found didn't go through while listed, and drops one that is gone", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    await openConfirmation(user);
    state.removeOutcomes.set(SECRET_1_ID, { outcome: "not_found" });
    state.secrets = [STRIPE];

    await user.click(confirmButton());

    await waitFor(() => {
      expect(liveNames()).toEqual(["STRIPE_KEY"]);
    });
    await settled(harness);
    await drawn();
    expect(rowAlert("STRIPE_KEY")).toBe("That didn't go through.");
    expect(selectedLine()).toBe("1 selected");
    expect(state.removeBodies).toEqual([
      [
        { secretId: SECRET_1_ID, versionId: VERSION_1_ID },
        { secretId: SECRET_2_ID, versionId: VERSION_1_ID },
      ],
    ]);
  });
});
