import {
  BASE_PATH,
  LIST_KEY,
  asksForAccess,
  failCalls,
  host,
  removedKey,
  SECRET_1_ID,
  SECRET_NEW_ID,
  SECRET_REMOVED_ID,
  VERSION_REPLACED_ID,
  accessPutKey,
  createRoleStore,
  drawn,
  editFirstPattern,
  environmentRow,
  liveNames,
  makeSecret,
  mountSecretsPage,
  pollList,
  refreshedAndDrawn,
  rowOf,
  saveNewKey,
  setRole,
  setRoleUnknown,
  setSource,
  settled,
  teamSource,
  viewer,
  type HarnessState,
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
  selectAll,
  selectedLine,
  tick,
} from "./secrets-bulk-remove-test-support";
import type { RoleStore } from "./secrets-page-environment-test-page";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  personalPoolSource,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  holdCall,
  openLimitsEditor,
  openRowMenuAction,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";

/** Whether a held Enter's repeat still presses `control`. */
const repeatsEnter = (control: HTMLElement): boolean =>
  fireEvent.keyDown(control, { key: "Enter", code: "Enter", repeat: true });

const boxes = (): HTMLElement[] =>
  screen.queryAllByRole("checkbox", { name: /^Select / });

describe("where the page offers no selection", () => {
  it.each([
    {
      where: "a server that removes one secret at a time",
      source: personalPoolSource(),
      capabilities: {},
      row: "secret-environment-row",
    },
    {
      where: "a viewer",
      source: teamSource("viewer"),
      capabilities: { bulkRemove: { max: 100 } },
      row: "secret-environment-row",
    },
    {
      where: "the released form",
      source: personalPoolSource(),
      capabilities: {
        environmentSecretsWrite: false,
        bulkRemove: { max: 100 },
      },
      row: "secret-row",
    },
  ])("draws no box and no bar for $where", async (options) => {
    const { harness } = mountSecretsPage({
      source: options.source,
      secrets: [STRIPE, OTHER],
      capabilities: options.capabilities,
    });

    expect(await screen.findAllByTestId(options.row)).toHaveLength(2);
    await settled(harness);
    await drawn();

    expect(boxes()).toHaveLength(0);
    expect(screen.queryByTestId("secrets-selection-bar")).toBeNull();
  });

  it("draws no Select all while no key is listed", async () => {
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      // A key still being cleaned up keeps the empty list from opening Add.
      removed: [
        removedKey(SECRET_REMOVED_ID, "OLD_KEY", [
          host("dev-box", "requested", false),
        ]),
      ],
      capabilities: { bulkRemove: { max: 100 } },
    });

    expect(await screen.findByTestId("secrets-add")).toBeTruthy();
    await settled(harness);

    expect(screen.queryByTestId("secrets-select-all")).toBeNull();
  });

  it("keeps the boxes and the selection when a later capabilities read fails", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    state.capabilitiesFailing = true;

    await refreshedAndDrawn(harness);

    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    expect(selectedLine()).toBe("1 selected");
  });
});

/** Opens a row's Replace and sends a new value, which the server holds. */
async function sendReplace(user: UserEvent, row: HTMLElement): Promise<void> {
  await openRowMenuAction(user, row, "secret-row-replace");
  const form = await within(row).findByTestId("secret-row-replace-form");
  await user.type(within(form).getByTestId("secret-editor-value"), "sk_new");
  await user.click(within(form).getByTestId("secret-editor-submit"));
}

const patch = `PATCH ${BASE_PATH}/${SECRET_1_ID}`;

describe("a row that can't be removed", () => {
  it.each([
    {
      key: "a GitHub-managed key",
      secret: makeSecret({ name: "GH_TOKEN", kind: "github" }),
      arrange: () => undefined,
      mode: "environment",
    },
    {
      key: "a key no access read names the mode of",
      secret: makeSecret({ name: "BARE_KEY" }),
      arrange: (state: HarnessState) => {
        state.bareAccessIds = [SECRET_1_ID];
      },
      mode: "unknown",
    },
  ])("locks the box of $key, and Select all skips it", async (options) => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [options.secret, OTHER],
      capabilities: { bulkRemove: { max: 100 } },
      setup: options.arrange,
    });
    await environmentRow("OTHER_KEY");
    await settled(harness);
    const name = options.secret.name;
    expect(rowOf(name).getAttribute("data-secret-mode")).toBe(options.mode);

    expect(boxOf(name).hasAttribute("disabled")).toBe(true);
    await user.click(selectAll());

    expect(isChecked(boxOf(name))).toBe(false);
    expect(selectAll().getAttribute("aria-checked")).toBe("true");
    expect(selectedLine()).toBe("1 selected");
  });

  it.each([
    {
      write: "a limits save",
      key: accessPutKey(SECRET_1_ID),
      version: STRIPE.versionId,
      start: async (user: UserEvent) => {
        const row = rowOf("STRIPE_KEY");
        const panel = await openLimitsEditor(user, row);
        await editFirstPattern(user, panel, "api.example.com");
        await user.click(within(panel).getByTestId("secret-access-save"));
      },
    },
    {
      write: "a Replace",
      key: patch,
      version: VERSION_REPLACED_ID,
      start: (user: UserEvent) => sendReplace(user, rowOf("STRIPE_KEY")),
    },
    {
      write: "a Replace made from Add",
      key: patch,
      version: VERSION_REPLACED_ID,
      start: async (user: UserEvent) => {
        await user.click(screen.getByTestId("secrets-add"));
        const editor = screen.getByTestId("secrets-inline-add");
        await saveNewKey(user, editor, "STRIPE_KEY");
        await user.click(
          await within(editor).findByTestId("secret-editor-replace-instead"),
        );
        await user.click(within(editor).getByTestId("secret-editor-submit"));
      },
    },
  ])(
    "leaves a selected key out while $write is in flight, and selects it again after",
    async (options) => {
      const user = userEvent.setup();
      const { harness, state } = await mountBulk({
        secrets: [STRIPE, OTHER, THIRD],
        max: 100,
        roleStore: undefined,
      });
      await tick(user, "STRIPE_KEY", "OTHER_KEY");
      const held = holdCall(harness, options.key, 0);

      await options.start(user);
      await held.reached;

      expect(boxOf("STRIPE_KEY").hasAttribute("disabled")).toBe(true);
      expect(isChecked(boxOf("STRIPE_KEY"))).toBe(false);
      expect(selectedLine()).toBe("1 selected");
      await user.click(selectAll());
      expect(selectedLine()).toBe("2 selected");
      await user.click(boxOf("THIRD_KEY"));
      await removeSelected(user);
      await waitFor(() => {
        expect(liveNames()).toEqual(["STRIPE_KEY", "THIRD_KEY"]);
      });
      expect(state.removeBodies).toEqual([
        [{ secretId: OTHER.secretId, versionId: OTHER.versionId }],
      ]);

      held.release();
      await waitFor(() => {
        expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
      });
      await settled(harness);
      await removeSelected(user);
      await waitFor(() => {
        expect(liveNames()).toEqual(["THIRD_KEY"]);
      });
      expect(state.removeBodies[1]).toEqual([
        { secretId: SECRET_1_ID, versionId: options.version },
      ]);
    },
  );
});

describe("Select all", () => {
  it("stays with Add and a row's panel open, and reads none, some and all", async () => {
    const user = userEvent.setup();
    await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    const checked = (): string | null =>
      selectAll().getAttribute("aria-checked");
    await user.click(screen.getByTestId("secrets-add"));
    expect(screen.getByTestId("secrets-inline-add")).toBeTruthy();
    expect(checked()).toBe("false");
    await openRowMenuAction(user, rowOf("OTHER_KEY"), "secret-row-remove");
    await within(rowOf("OTHER_KEY")).findByTestId("secret-inline-delete-panel");

    await tick(user, "STRIPE_KEY");
    expect(checked()).toBe("mixed");

    await user.click(selectAll());
    expect(checked()).toBe("true");
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    expect(isChecked(boxOf("OTHER_KEY"))).toBe(true);

    await user.click(selectAll());
    expect(checked()).toBe("false");
    expect(selectedLine()).toBeNull();
  });

  it("is counted by the bar, whose Clear empties the selection", async () => {
    const user = userEvent.setup();
    await mountBulk({
      secrets: [STRIPE, OTHER, THIRD],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    expect(selectedLine()).toBe("1 selected");
    await tick(user, "THIRD_KEY");
    expect(selectedLine()).toBe("2 selected");

    await user.click(screen.getByRole("button", { name: "Clear" }));

    expect(selectedLine()).toBeNull();
    expect(boxes().filter(isChecked)).toEqual([]);
  });
});

describe("how long a selection lasts", () => {
  it("drops a key a poll drops, and does not select it when it comes back", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY");

    state.secrets = [OTHER];
    await act(() => pollList(harness));
    await waitFor(() => {
      expect(selectedLine()).toBe("1 selected");
    });
    state.secrets = [STRIPE, OTHER];
    await act(() => pollList(harness));
    await environmentRow("STRIPE_KEY");
    await settled(harness);

    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(false);
    expect(selectedLine()).toBe("1 selected");
  });

  it("keeps the rows and the selection when a list read fails", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    state.plainListFailing = true;

    await act(() => pollList(harness));
    await screen.findByTestId("secrets-page-error");

    expect(liveNames()).toEqual(["STRIPE_KEY", "OTHER_KEY"]);
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    expect(selectedLine()).toBe("1 selected");
  });

  it("keeps known rows selectable when an access read fails", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    const failing = failCalls(harness, LIST_KEY, asksForAccess);

    await act(() => harness.queryClient.invalidateQueries());
    await settled(harness);
    await drawn();
    failing.stop();

    await tick(user, "STRIPE_KEY");
    expect(selectedLine()).toBe("1 selected");
  });

  it.each([
    {
      other: "another configuration",
      leave: (store: RoleStore) => {
        setSource(store, poolSource("editor"));
        setSource(store, null);
      },
    },
    {
      other: "another viewer",
      leave: (store: RoleStore) => {
        viewer.id = "user-them";
        setRole(store, "owner");
      },
    },
  ])("starts with nothing selected on $other", async ({ leave }) => {
    const user = userEvent.setup();
    const roleStore = createRoleStore();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore,
    });
    await tick(user, "STRIPE_KEY");

    leave(roleStore);
    await environmentRow("STRIPE_KEY");
    await settled(harness);

    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(false);
    expect(selectedLine()).toBeNull();
  });

  it("selects nothing when a Remove settles after edit rights were lost and given back", async () => {
    const user = userEvent.setup();
    const roleStore = createRoleStore();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore,
    });
    state.removeOutcomes.set(SECRET_1_ID, {
      outcome: "refused",
      code: "version_current",
    });
    await tick(user, "STRIPE_KEY");
    const held = holdRemoves(harness);
    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    setRoleUnknown(roleStore, true);
    setRoleUnknown(roleStore, false);
    held[0]();
    await settled(harness);
    await drawn();

    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(false);
    expect(selectedLine()).toBeNull();
  });
});

describe("the selection from the keyboard", () => {
  it("names every control, ticks with Space and returns focus from the confirmation", async () => {
    const user = userEvent.setup();
    await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });

    boxOf("STRIPE_KEY").focus();
    await user.keyboard(" ");
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    screen.getByRole("checkbox", { name: "Select OTHER_KEY" }).focus();
    await user.keyboard(" ");
    expect(selectAll().getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
    const remove = screen.getByRole("button", { name: "Remove 2 secrets" });

    remove.focus();
    await user.keyboard("{Enter}");
    await screen.findByTestId("confirm-destructive-dialog");
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(document.activeElement).toBe(remove);
    });
  });

  it("returns focus to the bar's Remove after a press that did not focus it", async () => {
    const user = userEvent.setup();
    await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    const remove = screen.getByRole("button", { name: "Remove 1 secret" });
    expect(document.activeElement).toBe(boxOf("STRIPE_KEY"));

    // Some browsers leave focus where it was when a button is clicked.
    fireEvent.click(remove);
    await screen.findByTestId("confirm-destructive-dialog");
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(document.activeElement).toBe(remove);
    });
  });

  it.each([
    {
      left: "a row that can be selected",
      secrets: [STRIPE, OTHER],
      select: ["STRIPE_KEY"],
      focused: () => selectAll(),
    },
    {
      left: "only rows that can't be selected",
      secrets: [
        STRIPE,
        makeSecret({ secretId: SECRET_NEW_ID, name: "GH", kind: "github" }),
      ],
      select: ["STRIPE_KEY"],
      focused: () => within(rowOf("GH")).getByTestId("secret-row-name"),
    },
    {
      left: "no live key",
      secrets: [STRIPE],
      select: ["STRIPE_KEY"],
      focused: () => screen.getByTestId("secrets-add"),
    },
  ])("moves focus on after a removal that leaves $left", async (options) => {
    const user = userEvent.setup();
    // A key still being cleaned up keeps the emptied list from opening Add.
    const { harness, state } = await mountBulk({
      secrets: options.secrets,
      max: 100,
      roleStore: undefined,
    });
    state.removed = [
      removedKey(SECRET_REMOVED_ID, "OLD_KEY", [
        host("dev-box", "requested", false),
      ]),
    ];
    await act(() => pollList(harness));
    await tick(user, ...options.select);

    await openConfirmation(user);
    await user.click(confirmButton());
    await waitFor(() => {
      expect(liveNames()).not.toContain("STRIPE_KEY");
    });
    await settled(harness);

    await waitFor(() => {
      expect(document.activeElement).toBe(options.focused());
    });
  });

  it("passes a row being removed over when it moves focus off the bar", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBulk({
      secrets: [
        STRIPE,
        makeSecret({ secretId: SECRET_NEW_ID, name: "GH", kind: "github" }),
      ],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    const held = holdRemoves(harness);

    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(rowOf("GH")).getByTestId("secret-row-name"),
      );
    });
    held[0]();
    await settled(harness);
  });

  it("moves focus to Select all after Clear, where Enter still held selects nothing", async () => {
    const user = userEvent.setup();
    await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY");
    screen.getByRole("button", { name: "Clear" }).focus();

    await user.keyboard("{Enter>}");
    await waitFor(() => {
      expect(document.activeElement).toBe(selectAll());
    });
    expect(repeatsEnter(selectAll())).toBe(false);
    await user.keyboard("{/Enter}");
    expect(selectedLine()).toBeNull();

    await user.keyboard("{Enter}");
    expect(selectedLine()).toBe("2 selected");
  });

  it.each([
    {
      control: "Select all, a key left",
      secrets: [STRIPE, OTHER],
      focused: () => selectAll(),
    },
    {
      control: "Add secret, no key left",
      secrets: [STRIPE],
      focused: () => screen.getByTestId("secrets-add"),
    },
  ])(
    "does nothing more with Enter held from the confirmation to $control",
    async (options) => {
      const user = userEvent.setup();
      const { harness, state } = await mountBulk({
        secrets: options.secrets,
        max: 100,
        roleStore: undefined,
      });
      // A key still being cleaned up keeps the emptied list from opening Add.
      state.removed = [
        removedKey(SECRET_REMOVED_ID, "OLD_KEY", [
          host("dev-box", "requested", false),
        ]),
      ];
      await act(() => pollList(harness));
      await tick(user, "STRIPE_KEY");
      await openConfirmation(user);
      confirmButton().focus();

      await user.keyboard("{Enter>}");
      await waitFor(() => {
        expect(liveNames()).not.toContain("STRIPE_KEY");
      });
      await settled(harness);
      await waitFor(() => {
        expect(document.activeElement).toBe(options.focused());
      });
      expect(repeatsEnter(options.focused())).toBe(false);
      await user.keyboard("{/Enter}");

      expect(selectedLine()).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(state.removeBodies).toHaveLength(1);
    },
  );
});
