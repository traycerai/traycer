import {
  SECRET_1_ID,
  accessPutKey,
  CLEAN_DELIVERY,
  FAILED_DELIVERY,
  type HarnessState,
  editFirstPattern,
  saveLimits,
  expandedUsage,
  environmentRow,
  mountOne,
} from "./secrets-page-environment-test-support";
import { waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { authnAnswer } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  holdCall,
  openLimitsEditor,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";
import {
  SECRET_ACCESS_CONFLICT_MESSAGE,
  SECRET_APPLYING_LABEL,
} from "@/lib/sandboxes/secrets-page-copy";
import userEvent, { type UserEvent } from "@testing-library/user-event";

describe("Secrets page where the environment takes keys by name", () => {
  describe("a key's domain limits", () => {
    it("opens Domain limits, sends exactly the revision and patterns, and reports it on the row", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      await saveLimits(user, row, "b.example");

      expect(state.putBodies).toEqual([
        {
          secretId: SECRET_1_ID,
          body: { accessRevision: 1, destinationPatterns: ["b.example"] },
        },
      ]);
      expect(within(row).queryByTestId("secret-row-notice")).toBeNull();
      expect(within(row).queryByTestId("secret-row-status")).toBeNull();
      const usage = await expandedUsage(user, row);
      await waitFor(() => {
        expect(usage.textContent).toContain("Only b.example");
      });
    });

    it("saves an empty limit list after the last pattern is removed", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      const panel = await openLimitsEditor(user, row);
      await user.click(
        within(panel).getByTestId("secret-access-pattern-remove"),
      );
      expect(
        within(panel).queryAllByTestId("secret-access-pattern-row"),
      ).toHaveLength(0);
      expect(state.putBodies).toHaveLength(0);
      await user.click(within(panel).getByTestId("secret-access-save"));

      await waitFor(() => {
        expect(state.putBodies).toHaveLength(1);
      });
      expect(state.putBodies[0]?.body).toEqual({
        accessRevision: 1,
        destinationPatterns: [],
      });
      await waitFor(() => {
        expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
      });
      expect(within(row).queryByTestId("secret-row-notice")).toBeNull();
    });

    it("cancels edits without a save or a change to the row", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "changed.example");
      await user.click(within(panel).getByTestId("secret-access-cancel"));

      expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
      expect(state.putBodies).toHaveLength(0);
      expect((await expandedUsage(user, row)).textContent).toContain(
        "Only a.example",
      );
    });

    it("shows Applying on the row while the save is pending", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const held = holdCall(harness, accessPutKey(SECRET_1_ID), 0);

      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      await user.click(within(panel).getByTestId("secret-access-save"));
      await held.reached;

      expect(
        within(row).getByTestId("secret-row-status").textContent,
      ).toContain(SECRET_APPLYING_LABEL);
      held.release();
      // A save handed to every running sandbox leaves the slot empty: no warning.
      await waitFor(() => {
        expect(within(row).queryByTestId("secret-row-status")).toBeNull();
      });
      expect(
        within(row).queryByTestId("secret-row-delivery-failed"),
      ).toBeNull();
    });

    it("keeps the editor open and marks nothing when the save throws", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      state.nextAccessPutThrows = true;

      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      await user.click(within(panel).getByTestId("secret-access-save"));

      expect(
        (await within(panel).findByTestId("secret-access-error")).textContent,
      ).toContain("Couldn't confirm this change. Try again.");
      expect(
        within(row).queryByTestId("secret-row-delivery-failed"),
      ).toBeNull();
    });

    it("keeps the editor open with the refusal's own words when authn refuses the save", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      harness.cloudResponses.set(accessPutKey(SECRET_1_ID), () =>
        authnAnswer(403, { code: "forbidden", error: "Forbidden" }),
      );

      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      await user.click(within(panel).getByTestId("secret-access-save"));

      expect(
        (await within(panel).findByTestId("secret-access-error")).textContent,
      ).toBe("This change needs permission.");
    });

    it("says limits don't apply when the key turns out to be fixed", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      state.nextStale = {
        code: "access_mode_fixed",
        message: "server words",
        patterns: ["a.example"],
        accessRevision: 1,
      };

      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      await user.click(within(panel).getByTestId("secret-access-save"));

      expect(
        (await within(row).findByTestId("secret-access-error")).textContent,
      ).toContain(SECRET_ACCESS_CONFLICT_MESSAGE.access_mode_fixed);
    });

    describe("retrying a failed delivery", () => {
      async function mountFailedDelivery(user: UserEvent): Promise<{
        readonly state: HarnessState;
        readonly row: HTMLElement;
        readonly retry: HTMLElement;
      }> {
        const { state } = mountOne(["a.example"]);
        state.delivery = FAILED_DELIVERY;
        const row = await environmentRow("API_KEY");
        await saveLimits(user, row, "b.example");
        const retry = await within(row).findByTestId(
          "secret-row-delivery-retry",
        );
        await waitFor(() => {
          expect(retry.hasAttribute("disabled")).toBe(false);
        });
        return { state, row, retry };
      }

      it("pushes the row's unchanged limits at its refetched revision", async () => {
        const user = userEvent.setup();
        const { state, retry } = await mountFailedDelivery(user);

        await user.click(retry);
        await waitFor(() => {
          expect(state.putBodies).toHaveLength(2);
        });
        expect(state.putBodies[1]?.body).toEqual({
          accessRevision: 2,
          destinationPatterns: ["b.example"],
        });
      });

      it("clears the failed line when the retry is handed to every running sandbox", async () => {
        const user = userEvent.setup();
        const { state, row, retry } = await mountFailedDelivery(user);
        state.delivery = CLEAN_DELIVERY;

        await user.click(retry);
        await waitFor(() => {
          expect(within(row).queryByTestId("secret-row-status")).toBeNull();
        });
        expect(
          within(row).queryByTestId("secret-row-delivery-failed"),
        ).toBeNull();
      });
    });
  });
});
