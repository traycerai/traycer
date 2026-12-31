import {
  SECRET_1_ID,
  SECRET_2_ID,
  VERSION_2_ID,
  TYPED_SECRET,
  BASE_PATH,
  CREATE_KEY,
  accessPutKey,
  FAILED_DELIVERY,
  asInput,
  makeSecret,
  mountSecretsPage,
  openGate,
  settled,
  saveNewKey,
  editFirstPattern,
  saveLimits,
  environmentRow,
  mountOne,
} from "./secrets-page-environment-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  authnAnswer,
  personalPoolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  holdCall,
  type HeldCall,
  openLimitsEditor,
  openRowMenuAction,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";
import userEvent, { type UserEvent } from "@testing-library/user-event";

describe("Secrets page where the environment takes keys by name", () => {
  describe("where focus goes when the control that held it goes", () => {
    async function openRemove(
      user: UserEvent,
      row: HTMLElement,
    ): Promise<HTMLElement> {
      await openRowMenuAction(user, row, "secret-row-remove");
      const confirm = await screen.findByTestId("secret-remove-confirm");
      await waitFor(() => {
        expect(confirm.hasAttribute("disabled")).toBe(false);
      });
      return confirm;
    }

    it("parks focus on the Add form while Save is pending, and hands it back to the Value field after a refusal, when Enter in Value sends the create", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      harness.cloudResponses.set(CREATE_KEY, () =>
        authnAnswer(400, { code: "invalid", error: "Refused." }),
      );
      const held = holdCall(harness, CREATE_KEY, 0);
      await user.type(
        asInput(within(editor).getByTestId("secret-editor-name")),
        "REFUSED_KEY",
      );
      await user.type(
        asInput(within(editor).getByTestId("secret-editor-value")),
        `${TYPED_SECRET}{Enter}`,
      );
      await held.reached;

      const save = within(editor).getByTestId("secret-editor-submit");
      expect(save).toHaveProperty("disabled", true);
      expect(save.hasAttribute("aria-disabled")).toBe(false);
      expect(document.activeElement?.hasAttribute("data-pending-focus")).toBe(
        true,
      );
      expect(editor.contains(document.activeElement)).toBe(true);

      held.release();
      await within(editor).findByTestId("secret-editor-problem");
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(editor).getByTestId("secret-editor-value"),
        );
      });
      expect(save).toHaveProperty("disabled", false);
    });

    async function openLimitsSaveHeldRefused(user: UserEvent): Promise<{
      readonly harness: TeamPageHarness;
      readonly row: HTMLElement;
      readonly panel: HTMLElement;
      readonly save: HTMLElement;
      readonly held: HeldCall;
    }> {
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      harness.cloudResponses.set(accessPutKey(SECRET_1_ID), () =>
        authnAnswer(400, { code: "invalid", error: "Refused." }),
      );
      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      const save = within(panel).getByTestId("secret-access-save");
      const held = holdCall(harness, accessPutKey(SECRET_1_ID), 0);
      return { harness, row, panel, save, held };
    }

    it("parks focus on the Domain limits form while a Space-pressed Save is pending, and gives it back to an enabled Save after the refusal", async () => {
      const user = userEvent.setup();
      const { panel, save, held } = await openLimitsSaveHeldRefused(user);
      act(() => {
        save.focus();
      });

      await user.keyboard(" ");
      await held.reached;

      expect(save).toHaveProperty("disabled", true);
      expect(save.hasAttribute("aria-disabled")).toBe(false);
      expect(document.activeElement).toBe(
        within(panel).getByTestId("secret-access-editor"),
      );
      held.release();
      await screen.findByTestId("secret-access-error");
      await waitFor(() => {
        expect(document.activeElement).toBe(save);
      });
      expect(save).toHaveProperty("disabled", false);
    });

    it("leaves focus where the person put it while a row Save is pending, and Save does not take it back after the refusal", async () => {
      const user = userEvent.setup();
      const { row, panel, save, held } = await openLimitsSaveHeldRefused(user);
      await user.click(save);
      await held.reached;
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(panel).getByTestId("secret-access-editor"),
        );
      });
      const opener = within(row).getByTestId("secret-row-name");
      act(() => {
        opener.focus();
      });

      held.release();
      await screen.findByTestId("secret-access-error");
      await waitFor(() => {
        expect(save).toHaveProperty("disabled", false);
      });

      expect(document.activeElement).toBe(opener);
    });

    it("puts focus on the row's menu when a row Replace accepted while its form held the parked focus closes the panel", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-replace");
      const form = await within(row).findByTestId("secret-row-replace-form");
      await user.type(
        asInput(within(form).getByTestId("secret-editor-value")),
        TYPED_SECRET,
      );
      const held = holdCall(harness, `PATCH ${BASE_PATH}/${SECRET_1_ID}`, 0);

      await user.click(within(form).getByTestId("secret-editor-submit"));
      await held.reached;
      expect(document.activeElement).toBe(form);
      held.release();

      await waitFor(() => {
        expect(screen.queryByTestId("secret-row-replace-form")).toBeNull();
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(row).getByTestId("secret-row-menu"),
        );
      });
    });

    it("moves focus from the parked Remove panel to Close when the destroy answers that only an older value went", async () => {
      const user = userEvent.setup();
      const { state } = mountOne([]);
      const row = await environmentRow("API_KEY");
      const confirm = await openRemove(user, row);
      const gate = openGate();
      state.destroyGate = gate.promise;
      state.destroyedOlderOnly = true;

      await user.click(confirm);
      await waitFor(() => {
        expect(confirm).toHaveProperty("disabled", true);
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByTestId("secret-inline-delete-panel"),
        );
      });
      gate.resolve();

      const close = await within(row).findByRole("button", { name: "Close" });
      expect(screen.queryByTestId("secret-remove-confirm")).toBeNull();
      await waitFor(() => {
        expect(document.activeElement).toBe(close);
      });
    });

    it("keeps focus on Save when a limits save is refused, which starts no refresh", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      harness.cloudResponses.set(accessPutKey(SECRET_1_ID), () =>
        authnAnswer(400, { code: "invalid", error: "Refused." }),
      );
      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      const save = within(panel).getByTestId("secret-access-save");

      await user.click(save);

      expect(
        (await screen.findByTestId("secret-access-error")).textContent,
      ).toBe("Refused.");
      await settled(harness);
      expect(document.activeElement).toBe(save);
    });

    it("moves focus to the panel's Cancel when a limits conflict leaves the new editor's fields disabled for the access refresh", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      state.nextStale = {
        code: "secret_access_stale",
        message: "Limits changed.",
        patterns: ["theirs.example"],
        accessRevision: 2,
      };
      const hold = openGate();
      state.accessGate = hold.promise;

      await user.click(within(panel).getByTestId("secret-access-save"));

      await waitFor(() => {
        expect(document.activeElement?.getAttribute("data-testid")).toBe(
          "secret-access-cancel",
        );
      });
      hold.resolve();
    });

    it("keeps focus on the row's menu through Cancel of its panel", async () => {
      const user = userEvent.setup();
      mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      const panel = await openLimitsEditor(user, row);
      await user.click(within(panel).getByTestId("secret-access-cancel"));

      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(row).getByTestId("secret-row-menu"),
        );
      });
    });

    it("puts focus on the row's menu when the delivery Retry turns into Applying, and the busy menu does not open", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
        setup: (state) => {
          state.delivery = FAILED_DELIVERY;
        },
      });
      const row = await environmentRow("API_KEY");
      await saveLimits(user, row, "b.example");
      const retry = await within(row).findByTestId("secret-row-delivery-retry");
      const held = holdCall(harness, accessPutKey(SECRET_1_ID), 0);

      await user.click(retry);
      await held.reached;

      const menu = within(row).getByTestId("secret-row-menu");
      expect(menu.getAttribute("aria-disabled")).toBe("true");
      await waitFor(() => {
        expect(document.activeElement).toBe(menu);
      });
      await user.click(menu);
      expect(screen.queryByRole("menu")).toBeNull();
      held.release();
    });

    it("puts focus on Add secret when Remove's Confirm goes with its key, and the other key stays", async () => {
      const user = userEvent.setup();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({ name: "KEY_A" }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "KEY_B",
            versionId: VERSION_2_ID,
          }),
        ],
      });
      const confirm = await openRemove(user, await environmentRow("KEY_A"));

      await user.click(confirm);

      await waitFor(() => {
        expect(
          screen
            .getAllByTestId("secret-environment-row")
            .map((entry) => entry.getAttribute("data-secret-name")),
        ).toEqual(["KEY_B"]);
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByTestId("secrets-add"));
      });
    });

    it("puts focus on the panel's first control, Add pattern, when the last domain pattern is removed", async () => {
      const user = userEvent.setup();
      mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);

      await user.click(
        within(panel).getByTestId("secret-access-pattern-remove"),
      );

      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(panel).getByTestId("secret-access-add-pattern"),
        );
      });
    });

    it("puts focus on the list when Add is cancelled while another row's panel is open", async () => {
      const user = userEvent.setup();
      mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await openLimitsEditor(user, row);

      await user.click(within(editor).getByTestId("secret-editor-cancel"));

      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByTestId("secrets-page"));
      });
    });
  });

  describe("where focus goes while the list is read again", () => {
    it("puts focus on Add secret when the first create is accepted on an empty list and its read is held", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      await settled(harness);
      const hold = openGate();
      state.plainListGate = hold.promise;

      await saveNewKey(user, editor, "FIRST_KEY");

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      expect(document.activeElement).toBe(screen.getByTestId("secrets-add"));
      hold.resolve();
      await environmentRow("FIRST_KEY");
    });

    it("keeps focus off the page body when a list Retry from the error state succeeds", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.plainListFailing = true;
        },
      });
      const retry = await within(
        await screen.findByTestId("secrets-page-error"),
      ).findByRole("button", { name: "Retry" });
      state.plainListFailing = false;

      await user.click(retry);

      await environmentRow("API_KEY");
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
      expect([
        screen.getByTestId("secrets-add"),
        screen.getByTestId("secrets-page"),
      ]).toContain(document.activeElement);
    });
  });
});
