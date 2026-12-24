import {
  CLEAN_DELIVERY,
  FAILED_DELIVERY,
  TYPED_SECRET,
  accessPutKey,
  createRoleStore,
  drawn,
  editFirstPattern,
  environmentRow,
  liveNames,
  pollList,
  rowOf,
  saveLimits,
  saveNewKey,
  setRoleUnknown,
  settled,
  type MountedPage,
} from "./secrets-page-environment-test-support";
import {
  OTHER,
  STRIPE,
  boxOf,
  holdRemoves,
  isChecked,
  mountBulk,
  removeSelected,
  rowAlert,
  selectAll,
  selectButton,
  selectedLine,
  tick,
} from "./secrets-bulk-remove-test-support";
import type { RoleStore } from "./secrets-page-environment-test-page";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  holdCall,
  openLimitsEditor,
  openRowMenuAction,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";
import {
  SECRET_REMOVE_NOT_CURRENT,
  SECRET_REMOVE_STALE,
} from "@/lib/sandboxes/secrets-page-copy";

describe("a key the last run left", () => {
  /** STRIPE_KEY selected with why, as a run the server refused leaves it. */
  async function leaveStripe(
    user: UserEvent,
    roleStore: RoleStore | undefined,
  ): Promise<MountedPage> {
    const mounted = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore,
    });
    mounted.state.removeOutcomes.set(STRIPE.secretId, { outcome: "not_found" });
    await tick(user, "STRIPE_KEY");
    await removeSelected(user);
    await waitFor(() => {
      expect(rowAlert("STRIPE_KEY")).toBe("That didn't go through.");
    });
    await settled(mounted.harness);
    return mounted;
  }

  it("brings selecting back with why, after Cancel of an earlier selection and after the page is opened again", async () => {
    const user = userEvent.setup();
    const { harness, state, remount } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    state.removeOutcomes.set(STRIPE.secretId, { outcome: "not_found" });
    await tick(user, "STRIPE_KEY");
    const held = holdRemoves(harness);
    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });
    await user.click(selectButton());
    await user.click(screen.getByTestId("secrets-select-cancel"));
    expect(screen.queryByTestId("secrets-select-all")).toBeNull();

    held[0]();
    await waitFor(() => {
      expect(rowAlert("STRIPE_KEY")).toBe("That didn't go through.");
    });
    expect(selectAll()).toBeTruthy();

    remount();
    await environmentRow("STRIPE_KEY");
    await settled(harness);

    expect(selectAll()).toBeTruthy();
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    expect(rowAlert("STRIPE_KEY")).toBe("That didn't go through.");
  });

  it("drops the line while it is sent again", async () => {
    const user = userEvent.setup();
    const { harness } = await leaveStripe(user, undefined);
    const held = holdRemoves(harness);

    await removeSelected(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    expect(rowOf("STRIPE_KEY").textContent).toContain("Removing");
    expect(rowAlert("STRIPE_KEY")).toBeNull();
    held[0]();
    await settled(harness);
  });

  it("is cleared with the rest of the selection", async () => {
    const user = userEvent.setup();
    await leaveStripe(user, undefined);
    await tick(user, "OTHER_KEY");
    expect(selectedLine()).toBe("2 selected");

    await user.click(screen.getByRole("button", { name: "Clear" }));

    expect(selectedLine()).toBeNull();
    expect(rowAlert("STRIPE_KEY")).toBeNull();
  });

  it("is an ordinary row when it comes back after a list without it", async () => {
    const user = userEvent.setup();
    const { harness, state } = await leaveStripe(user, undefined);

    state.secrets = [OTHER];
    await act(() => pollList(harness));
    await waitFor(() => {
      expect(liveNames()).toEqual(["OTHER_KEY"]);
    });
    state.secrets = [STRIPE, OTHER];
    await act(() => pollList(harness));
    await environmentRow("STRIPE_KEY");

    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(false);
    expect(rowAlert("STRIPE_KEY")).toBeNull();
  });

  it("is an ordinary row once edit rights were lost and given back", async () => {
    const user = userEvent.setup();
    const roleStore = createRoleStore();
    const { harness } = await leaveStripe(user, roleStore);

    setRoleUnknown(roleStore, true);
    setRoleUnknown(roleStore, false);
    await settled(harness);
    expect(rowAlert("STRIPE_KEY")).toBeNull();
    expect(selectedLine()).toBeNull();

    // The next run says why again.
    await tick(user, "STRIPE_KEY");
    await removeSelected(user);
    await waitFor(() => {
      expect(rowAlert("STRIPE_KEY")).toBe("That didn't go through.");
    });
    await settled(harness);
  });

  it("counts as selected to Select all", async () => {
    const user = userEvent.setup();
    const { harness, state } = await leaveStripe(user, undefined);
    state.secrets = [STRIPE];
    await act(() => pollList(harness));
    await waitFor(() => {
      expect(liveNames()).toEqual(["STRIPE_KEY"]);
    });
    expect(selectAll().textContent).toBe("Deselect all");

    await user.click(selectAll());

    expect(selectedLine()).toBeNull();
  });
});

type Write = (user: UserEvent, page: MountedPage) => Promise<void>;

const inStripe = () => within(rowOf("STRIPE_KEY"));

const openPanel =
  (action: "secret-row-replace" | "secret-row-remove"): Write =>
  async (user, { harness }) => {
    await openRowMenuAction(user, rowOf("STRIPE_KEY"), action);
    await settled(harness);
  };

const confirmOwnRemove: Write = async (user) => {
  await user.click(
    within(inStripe().getByTestId("secret-inline-delete-panel")).getByRole(
      "button",
      { name: /^Remove/ },
    ),
  );
};

describe("a left key's own write after the run", () => {
  /** Selects STRIPE_KEY after `before`, and a run leaves it with why. */
  async function leaveAfter(
    user: UserEvent,
    before: Write,
  ): Promise<MountedPage> {
    const page = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    page.state.removeOutcomes.set(STRIPE.secretId, { outcome: "stale" });
    await before(user, page);
    await tick(user, "STRIPE_KEY");
    await removeSelected(user);
    await inStripe().findByText(SECRET_REMOVE_STALE);
    await settled(page.harness);
    return page;
  }

  it.each<{
    readonly write: string;
    readonly before: Write;
    readonly send: Write;
  }>([
    {
      write: "Replace value, open since before the run",
      before: openPanel("secret-row-replace"),
      send: async (user) => {
        const form = inStripe().getByTestId("secret-row-replace-form");
        await user.type(
          within(form).getByTestId("secret-editor-value"),
          TYPED_SECRET,
        );
        await user.keyboard("{Enter}");
        await inStripe().findByText("Replaced");
      },
    },
    {
      write: "Domain limits, open since before the run",
      before: async (user) => {
        const panel = await openLimitsEditor(user, rowOf("STRIPE_KEY"));
        await editFirstPattern(user, panel, "api.stripe.example");
      },
      send: async (user) => {
        await user.click(inStripe().getByTestId("secret-access-save"));
      },
    },
    {
      write: "a Retry of its limits",
      before: async (user, { state }) => {
        state.delivery = FAILED_DELIVERY;
        await saveLimits(user, rowOf("STRIPE_KEY"), "api.stripe.example");
        state.delivery = CLEAN_DELIVERY;
      },
      send: async (user) => {
        await user.click(inStripe().getByTestId("secret-row-delivery-retry"));
      },
    },
    {
      write: "its own Remove, which only took an older value",
      before: openPanel("secret-row-remove"),
      send: async (user, page) => {
        page.state.destroyedOlderOnly = true;
        await confirmOwnRemove(user, page);
        await inStripe().findByText(SECRET_REMOVE_NOT_CURRENT);
      },
    },
    {
      write: "its own Remove, with the list unreadable after it",
      before: openPanel("secret-row-remove"),
      send: async (user, page) => {
        page.state.plainListFailing = true;
        await confirmOwnRemove(user, page);
      },
    },
    {
      write: "a Replace from Add, open since before the run",
      before: async (user) => {
        await user.click(screen.getByTestId("secrets-add"));
        const editor = await screen.findByTestId("secret-inline-editor");
        await saveNewKey(user, editor, "STRIPE_KEY");
        await user.click(
          await within(editor).findByTestId("secret-editor-replace-instead"),
        );
      },
      send: async (user) => {
        await user.click(
          await within(screen.getByTestId("secrets-inline-add")).findByTestId(
            "secret-editor-submit",
          ),
        );
        await inStripe().findByText("Replaced");
      },
    },
  ])(
    "drops why it was left once accepted: $write",
    async ({ before, send }) => {
      const user = userEvent.setup();
      const page = await leaveAfter(user, before);
      await send(user, page);
      await settled(page.harness);
      await drawn();

      expect(inStripe().queryByText(SECRET_REMOVE_STALE)).toBeNull();
      expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    },
  );

  it("keeps why it was left through a run of other keys, until accepted", async () => {
    const user = userEvent.setup();
    const { harness } = await leaveAfter(user, async (_, page) => {
      const panel = await openLimitsEditor(user, rowOf("STRIPE_KEY"));
      await editFirstPattern(user, panel, "api.stripe.example");
      await settled(page.harness);
    });
    const saving = holdCall(harness, accessPutKey(STRIPE.secretId), 0);
    // Its own save in flight keeps it out of the run.
    await user.click(inStripe().getByTestId("secret-access-save"));
    await tick(user, "OTHER_KEY");
    expect(selectedLine()).toBe("1 selected");

    await removeSelected(user);
    await waitFor(() => {
      expect(liveNames()).toEqual(["STRIPE_KEY"]);
    });
    await drawn();
    expect(inStripe().getByText(SECRET_REMOVE_STALE)).toBeTruthy();

    saving.release();
    await settled(harness);
    await drawn();
    expect(inStripe().queryByText(SECRET_REMOVE_STALE)).toBeNull();
  });

  it("keeps why it was left when refused", async () => {
    const user = userEvent.setup();
    const page = await leaveAfter(user, openPanel("secret-row-remove"));
    page.state.destroyRefused = true;

    await confirmOwnRemove(user, page);
    await inStripe().findByTestId("secret-remove-error");
    await settled(page.harness);

    expect(inStripe().getByText(SECRET_REMOVE_STALE)).toBeTruthy();
  });
});
