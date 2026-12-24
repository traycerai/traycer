import {
  ENV,
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_EXTRA_ID,
  SECRET_REMOVED_ID,
  SECRET_NEW_ID,
  VERSION_1_ID,
  VERSION_2_ID,
  ADDED_AT,
  TYPED_SECRET,
  BASE_PATH,
  CREATE_KEY,
  accessPutKey,
  CLEAN_DELIVERY,
  FAILED_DELIVERY,
  type HarnessState,
  type MountedPage,
  asInput,
  makeSecret,
  toHostSecret,
  mountSecretsPage,
  CAPABILITIES_KEY_HEAD,
  capabilityReads,
  refreshCapabilities,
  refreshedAndDrawn,
  type Gate,
  openGate,
  plainListReads,
  pollList,
  settled,
  saveNewKey,
  editFirstPattern,
  saveLimits,
  expandedUsage,
  environmentRow,
  mountOne,
  servingComputer,
} from "./secrets-page-environment-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SandboxSecretsCapabilitiesResponse } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  authnAnswer,
  personalPoolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { authnSecret } from "@/components/settings/environment/__tests__/team-environment-cloud-handlers";
import {
  holdCall,
  type HeldCall,
  openLimitsEditor,
  openRowMenuAction,
  patternValues,
  removalFixture,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { READ_BOUND_MS } from "@/hooks/environment/team/use-bounded-read";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { SECRETS } from "@/components/settings/panels/secrets.definitions";
import {
  REMOVED_SECRETS_CLEANUP,
  REMOVED_SECRETS_NEEDS_RETRY,
  REMOVED_SECRET_RETRY_LABEL,
  SECRET_ACCESS_CONFLICT_MESSAGE,
  SECRET_APPLYING_LABEL,
  removedSecretCopiesLine,
  removedSecretsLabel,
  secretRemoveImpactLine,
} from "@/lib/sandboxes/secrets-page-copy";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

describe("Secrets page where the environment takes keys by name", () => {
  it("names what the page is for in its subtitle", async () => {
    mountSecretsPage({ source: personalPoolSource(), secrets: [] });
    expect(await screen.findByText(SECRETS.page.description)).toBeTruthy();
  });

  describe("which form the capabilities read selects", () => {
    async function expectReleasedPage(harness: TeamPageHarness): Promise<void> {
      const user = userEvent.setup();
      expect(await screen.findAllByTestId("secret-row")).toHaveLength(2);
      await waitFor(() => {
        expect(
          harness.cloudRequests.some((request) =>
            new URL(request.url).pathname.endsWith("/capabilities"),
          ),
        ).toBe(true);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      await user.click(screen.getByTestId("secrets-add"));
      expect(await screen.findByTestId("add-secret-dialog")).toBeTruthy();
    }

    it("keeps the released page when the environment takes no keys by value", async () => {
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        capabilities: { environmentSecretsWrite: false },
        secrets: [
          makeSecret({ name: "API_KEY", accessMode: "fixed" }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "ENV_KEY",
            versionId: VERSION_2_ID,
          }),
        ],
      });
      await expectReleasedPage(harness);
    });

    it("keeps the released page when the capabilities read fails", async () => {
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        capabilitiesFail: true,
        secrets: [
          makeSecret({ name: "API_KEY", accessMode: "fixed" }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "ENV_KEY",
            versionId: VERSION_2_ID,
          }),
        ],
      });
      await expectReleasedPage(harness);
    });
  });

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

  describe("on a computer's own page where the environment is Personal", () => {
    it("names Personal, never this team, in the remove line", async () => {
      const user = userEvent.setup();
      useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
      mountSecretsPage({
        source: { kind: "host" },
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await user.click(within(editor).getByTestId("secret-editor-cancel"));

      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-replace");
      await screen.findByTestId("secret-row-replace-form");
      await user.click(await screen.findByTestId("secret-editor-cancel"));

      await openRowMenuAction(
        user,
        await environmentRow("API_KEY"),
        "secret-row-remove",
      );
      expect(
        (await screen.findByTestId("secret-remove-impact")).textContent,
      ).toBe(secretRemoveImpactLine("Personal", "environment"));
      expect(document.body.textContent).not.toContain("this team");
    });

    it("draws the released form at once when the environment is unnamed, the session cannot ask and a list has answered", async () => {
      useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
      const naming = openGate();
      const secret = makeSecret({ name: "API_KEY" });
      mountSecretsPage({
        source: { kind: "host" },
        secrets: [secret],
        renderMode: "page",
        setup: (held) => {
          held.environmentListGate = naming.promise;
        },
        seed: (harness) => {
          // Mounting the harness signs the session in: lapse it before the
          // page draws.
          useAuthStore.setState({ status: "unverified" });
          // The list a visit before the session lapsed read, under the key the
          // page reads while the environment is still being named.
          harness.queryClient.setQueryData(
            environmentCloudQuery(
              "environment.secrets.list",
              { environmentId: null },
              "user-me",
              [],
            ).queryKey,
            { secrets: [toHostSecret(secret)], removed: [] },
          );
        },
      });

      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(screen.getByTestId("secrets-add")).toBeTruthy();
      expect(screen.queryByRole("list", { name: "Secrets" })).toBeNull();
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
      naming.resolve();
    });
  });

  describe("until the capabilities answer is known", () => {
    function mountHeld(
      capabilities: Partial<SandboxSecretsCapabilitiesResponse>,
    ): {
      readonly gate: Gate;
    } {
      const gate = openGate();
      mountSecretsPage({
        source: personalPoolSource(),
        capabilities,
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });
      return { gate };
    }

    it("shows names only, then the environment form when the answer is true", async () => {
      const { gate } = mountHeld({ environmentSecretsWrite: true });

      const names = await screen.findByRole("list", { name: "Secrets" });
      expect(within(names).getByText("API_KEY")).toBeTruthy();
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();

      gate.resolve();
      await environmentRow("API_KEY");
    });

    it("opens the released form with Add when the answer is false", async () => {
      const { gate } = mountHeld({ environmentSecretsWrite: false });
      await screen.findByRole("list", { name: "Secrets" });

      gate.resolve();
      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(screen.getByTestId("secrets-add")).toBeTruthy();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
    });
  });

  describe("a form that is open when a later capabilities answer disagrees", () => {
    async function openDraftPanelAndFailedLine(user: UserEvent): Promise<{
      readonly harness: TeamPageHarness;
      readonly state: HarnessState;
      readonly rowA: HTMLElement;
      readonly rowB: HTMLElement;
      readonly retry: HTMLElement;
    }> {
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({ name: "A_KEY", patterns: ["a.example"] }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "B_KEY",
            versionId: VERSION_2_ID,
            patterns: ["b.example"],
          }),
        ],
      });
      const rowA = await environmentRow("A_KEY");
      const rowB = await environmentRow("B_KEY");

      await user.click(await screen.findByTestId("secrets-add"));
      await user.type(
        asInput(
          within(screen.getByTestId("secrets-inline-add")).getByTestId(
            "secret-editor-name",
          ),
        ),
        "DRAFT_KEY",
      );
      const panelB = await openLimitsEditor(user, rowB);
      state.delivery = FAILED_DELIVERY;
      await saveLimits(user, rowA, "a2.example");
      const retry = await within(rowA).findByTestId(
        "secret-row-delivery-retry",
      );
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      await editFirstPattern(user, panelB, "edited.example");
      return { harness, state, rowA, rowB, retry };
    }

    function expectEverythingKept(rows: {
      readonly rowA: HTMLElement;
      readonly rowB: HTMLElement;
      readonly retry: HTMLElement;
    }): void {
      expect(
        asInput(
          within(screen.getByTestId("secrets-inline-add")).getByTestId(
            "secret-editor-name",
          ),
        ).value,
      ).toBe("DRAFT_KEY");
      expect(
        patternValues(within(rows.rowB).getByTestId("secret-row-access-panel")),
      ).toEqual(["edited.example"]);
      expect(within(rows.rowA).getByTestId("secret-row-delivery-retry")).toBe(
        rows.retry,
      );
      expect(rows.retry.hasAttribute("disabled")).toBe(false);
      expect(screen.queryByTestId("secret-row")).toBeNull();
    }

    it("keeps a draft, a panel and a Failed line when a refresh answers false", async () => {
      const user = userEvent.setup();
      const open = await openDraftPanelAndFailedLine(user);
      open.state.capabilities = {
        ...open.state.capabilities,
        environmentSecretsWrite: false,
      };

      await refreshedAndDrawn(open.harness);

      expectEverythingKept(open);
    });

    it("keeps them when a refresh fails", async () => {
      const user = userEvent.setup();
      const open = await openDraftPanelAndFailedLine(user);
      open.state.capabilitiesFailing = true;

      await refreshedAndDrawn(open.harness);

      expectEverythingKept(open);
    });
  });

  describe("a released form that is already chosen", () => {
    async function mountReleasedWithDraft(
      user: UserEvent,
      how: "false" | "failed",
    ): Promise<MountedPage> {
      const page = mountSecretsPage({
        source: personalPoolSource(),
        capabilities: { environmentSecretsWrite: false },
        capabilitiesFail: how === "failed",
        secrets: [makeSecret({ name: "API_KEY" })],
      });
      await user.click(await screen.findByTestId("secrets-add"));
      await user.click(await screen.findByTestId("secret-kind-option-api_key"));
      fireEvent.change(await screen.findByTestId("secret-form-name"), {
        target: { value: "TYPED_NAME" },
      });
      return page;
    }

    it.each(["false", "failed"] as const)(
      "keeps an open Add dialog and its typed text when a later answer is true, and gives the environment form on the next visit (first answer %s)",
      async (how) => {
        const user = userEvent.setup();
        const page = await mountReleasedWithDraft(user, how);
        page.state.capabilitiesFailing = false;
        page.state.capabilities = {
          ...page.state.capabilities,
          environmentSecretsWrite: true,
        };

        await refreshCapabilities(page.harness);

        expect(asInput(screen.getByTestId("secret-form-name")).value).toBe(
          "TYPED_NAME",
        );
        expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(
          0,
        );
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();

        page.remount();
        await environmentRow("API_KEY");
      },
    );

    /** The open Add dialog's API key form, filled, with a computer serving. */
    async function fillReleasedForm(user: UserEvent): Promise<MountedPage> {
      servingComputer.serves = true;
      const page = await mountReleasedWithDraft(user, "false");
      fireEvent.change(screen.getByTestId("secret-form-hosts"), {
        target: { value: "api.stripe.com" },
      });
      fireEvent.change(screen.getByTestId("secret-form-value"), {
        target: { value: TYPED_SECRET },
      });
      await settled(page.harness);
      return page;
    }

    it("closes the Add dialog once the key is saved, while the host's read of the change is still held", async () => {
      const user = userEvent.setup();
      const { harness, state } = await fillReleasedForm(user);
      harness.cloudResponses.set(`POST ${BASE_PATH}`, () => {
        const created = makeSecret({
          secretId: SECRET_NEW_ID,
          name: "TYPED_NAME",
        });
        state.secrets = [...state.secrets, created];
        return authnAnswer(201, {
          secret: authnSecret(toHostSecret(created)),
        });
      });
      const hold = openGate();
      state.readNowGate = hold.promise;

      await user.click(screen.getByTestId("secret-form-continue"));
      await user.click(await screen.findByTestId("secret-save"));

      await waitFor(() => {
        expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
      });
      await waitFor(() => {
        expect(state.readNowReceived).toBe(1);
      });

      hold.resolve();
      await settled(harness);
      expect(state.readNowReceived).toBe(1);
    });

    it("shows what Verify found in the Add dialog, while the host's read is still held", async () => {
      const user = userEvent.setup();
      const { harness, state } = await fillReleasedForm(user);
      harness.cloudResponses.set(`POST ${BASE_PATH}/verify`, () =>
        authnAnswer(200, { evidence: "probe_accepted" }),
      );
      const hold = openGate();
      state.readNowGate = hold.promise;

      await user.click(screen.getByTestId("secret-form-verify"));

      expect(
        (await screen.findByTestId("secret-form-verify-line")).textContent,
      ).toBe(
        "Reached the destination. The key is checked the first time an agent uses it.",
      );
      await waitFor(() => {
        expect(state.readNowReceived).toBe(1);
      });

      hold.resolve();
      await settled(harness);
      expect(state.readNowReceived).toBe(1);
    });
  });

  describe("the list read across the choice of form", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function advance(ms: number): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    it("ends the wait at the list's own 15 seconds, however late the capabilities answer", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const caps = openGate();
      const list = openGate();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = caps.promise;
          held.plainListGate = list.promise;
        },
      });

      await advance(READ_BOUND_MS - 3_000);
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
      caps.resolve();
      await advance(2_999);
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();

      await advance(1);
      expect(screen.getByTestId("secrets-page-error")).toBeTruthy();
      list.resolve();
    });

    it("keeps the Retry shown before the choice connected and working after it, in the same row", async () => {
      const user = userEvent.setup();
      const caps = openGate();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = caps.promise;
          held.plainListFailing = true;
        },
      });
      const row = await screen.findByTestId("secrets-page-error");
      expect(row.getAttribute("role")).toBe("status");
      const retry = within(row).getByRole("button", { name: "Retry" });
      // The keyboard reaches Retry before the capabilities have answered.
      retry.focus();
      expect(document.activeElement).toBe(retry);

      caps.resolve();
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
        expect(
          harness.queryClient.isFetching({
            predicate: (query) =>
              JSON.stringify(query.queryKey).includes(CAPABILITIES_KEY_HEAD),
          }),
        ).toBe(0);
      });
      await waitFor(() => {
        expect(
          screen.getByTestId("secrets-page-error").getAttribute("role"),
        ).toBe("alert");
      });
      expect(retry.isConnected).toBe(true);
      expect(screen.getByTestId("secrets-page-error")).toBe(row);
      expect(document.activeElement).toBe(retry);

      state.plainListFailing = false;
      const reads = plainListReads(harness);
      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(plainListReads(harness)).toBeGreaterThan(reads);
      });
      await environmentRow("API_KEY");
      expect(screen.queryByTestId("secrets-page-error-list")).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
    });

    it("draws a failed list read as an alert row of the list on the environment form", async () => {
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        setup: (held) => {
          held.plainListFailing = true;
        },
      });

      const row = await screen.findByTestId("secrets-page-error");
      await waitFor(() => {
        expect(row.getAttribute("role")).toBe("alert");
      });
      expect(row.tagName).toBe("LI");
      expect(within(row).getByRole("button", { name: "Retry" })).toBeTruthy();
    });

    it("chooses the released form when the capabilities and the list are both held past 15 seconds", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const caps = openGate();
      const list = openGate();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = caps.promise;
          held.plainListGate = list.promise;
        },
      });

      await advance(READ_BOUND_MS);
      expect(screen.getByTestId("secrets-page-error")).toBeTruthy();
      // The deadline has fired; the reads that follow are awaited for real.
      vi.useRealTimers();

      // The list that was held is read again on Retry: a released form shows
      // its rows with Add, an environment form would show neutral rows.
      list.resolve();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(screen.getByTestId("secrets-add")).toBeTruthy();

      caps.resolve();
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });
      await settled(harness);
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
    });
  });

  describe("which keys the page lists", () => {
    it("lists an ordinary key and leaves out a harness, a connector and a provider key, and still shows a removal in progress of a harness key", async () => {
      const user = userEvent.setup();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({
            name: "FIXED_KEY",
            accessMode: "fixed",
            accessRevision: 0,
          }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "HARNESS_KEY",
            kind: "harness",
          }),
          makeSecret({
            secretId: SECRET_NEW_ID,
            name: "CONNECTOR_KEY",
            kind: "mcp_credential",
          }),
          makeSecret({
            secretId: SECRET_EXTRA_ID,
            name: "PROVIDER_KEY",
            kind: "provider",
          }),
        ],
        removed: [
          {
            id: SECRET_REMOVED_ID,
            name: "OLD_HARNESS_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });

      const rows = await screen.findAllByTestId("secret-environment-row");
      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent).toContain("FIXED_KEY");
      for (const hidden of ["HARNESS_KEY", "CONNECTOR_KEY", "PROVIDER_KEY"]) {
        expect(screen.queryByText(hidden)).toBeNull();
      }
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      expect(
        (await screen.findByTestId("removed-secret-row")).textContent,
      ).toContain("OLD_HARNESS_KEY");
    });
  });

  describe("the page's own Details in the header", () => {
    it.each([
      ["environment", {}, 0],
      ["released", { environmentSecretsWrite: false }, 1],
    ] as const)(
      "is drawn on the %s form only where it is released",
      async (form, capabilities, expected) => {
        mountSecretsPage({
          source: personalPoolSource(),
          capabilities,
          secrets: [makeSecret({ name: "API_KEY", accessMode: "fixed" })],
          renderMode: "framed",
        });

        await screen.findByTestId(
          form === "environment" ? "secret-environment-row" : "secret-row",
        );
        await waitFor(() => {
          expect(screen.getAllByTestId("secrets-page")).toHaveLength(1);
        });
        const headerDetails = screen
          .queryAllByRole("button", { name: "Details" })
          .filter((button) => button.closest("li") === null);
        expect(headerDetails).toHaveLength(expected);
      },
    );
  });

  describe("removed keys still being cleaned up", () => {
    const versionReads = (harness: TeamPageHarness): number =>
      harness.paramsOf("environment.secrets.versions").length;

    it("says one tail line for the removals, drawn from the list alone, and reads no versions until it is opened", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });

      const disclosure = await screen.findByTestId(
        "secrets-removed-disclosure",
      );
      expect(disclosure.tagName).toBe("LI");
      expect(
        within(disclosure).getByTestId("secrets-removed-toggle").textContent,
      ).toContain(removedSecretsLabel(1));
      expect(disclosure.textContent).toContain(REMOVED_SECRETS_CLEANUP);
      expect(disclosure.textContent).not.toContain(REMOVED_SECRETS_NEEDS_RETRY);
      expect(screen.queryByTestId("removed-secret-row")).toBeNull();
      expect(versionReads(harness)).toBe(0);

      await user.click(
        within(disclosure).getByTestId("secrets-removed-toggle"),
      );
      const row = await screen.findByTestId("removed-secret-row");
      await settled(harness);
      expect(versionReads(harness)).toBe(0);

      await user.click(within(row).getByTestId("removed-secret-row-name"));
      await waitFor(() => {
        expect(versionReads(harness)).toBe(1);
      });
    });

    it("says the cleanup needs a retry in the tail when the list names a host that failed", async () => {
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
          {
            id: SECRET_REMOVED_ID,
            name: "STUCK_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
      });

      const disclosure = await screen.findByTestId(
        "secrets-removed-disclosure",
      );
      expect(disclosure.textContent).toContain(removedSecretsLabel(2));
      expect(disclosure.textContent).toContain(REMOVED_SECRETS_NEEDS_RETRY);
      expect(disclosure.textContent).not.toContain(REMOVED_SECRETS_CLEANUP);
    });

    it("keeps the group's summary line as one status element whose words change in place", async () => {
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });
      const status = await screen.findByTestId("secrets-removed-status");
      expect(status.getAttribute("role")).toBe("status");
      expect(status.textContent).toBe(REMOVED_SECRETS_CLEANUP);

      state.removed = [
        {
          id: SECRET_2_ID,
          name: "OLD_KEY",
          removal: removalFixture(true, ADDED_AT),
        },
      ];
      await pollList(harness);

      await waitFor(() => {
        expect(status.textContent).toContain(REMOVED_SECRETS_NEEDS_RETRY);
      });
      expect(screen.getByTestId("secrets-removed-status")).toBe(status);
    });

    it("names the sandboxes still holding a copy when opened, and Retry cleanup removes the key again", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });

      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      expect(within(row).getByTestId("secret-removal-status").textContent).toBe(
        removedSecretCopiesLine(1),
      );
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const opened = await within(row).findByTestId(
        "removed-secret-row-opened",
      );
      expect(opened.textContent).toContain("dev-box");
      await user.click(
        within(opened).getByRole("button", {
          name: `${REMOVED_SECRET_RETRY_LABEL} of OLD_KEY`,
        }),
      );
      await waitFor(() => {
        expect(harness.paramsOf("environment.secrets.destroy")).toEqual([
          {
            environmentId: ENV,
            secretId: SECRET_2_ID,
            versionId: VERSION_1_ID,
          },
        ]);
      });
    });

    it("says which host couldn't delete its copy once a host reports it", async () => {
      const user = userEvent.setup();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
      });

      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const status = await screen.findByTestId("secret-removal-status");
      expect(status.textContent).toContain("dev-box couldn't delete its copy");
    });
  });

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

    it("parks focus on the removed row's opener when Enter is held on Retry cleanup, keeps the row open, and gives focus back to an enabled Retry after a refused destroy that a fresh Enter repeats", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
        setup: (held) => {
          held.destroyRefused = true;
        },
      });
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      const opener = within(row).getByTestId("removed-secret-row-name");
      await user.click(opener);
      const retry = await within(row).findByTestId("removed-secret-retry");
      const hold = openGate();
      state.versionsGate = hold.promise;
      act(() => {
        retry.focus();
      });

      await user.keyboard("{Enter>3/}");

      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", true);
      });
      expect(retry.hasAttribute("aria-disabled")).toBe(false);
      expect(document.activeElement).toBe(opener);
      expect(within(row).getByTestId("removed-secret-retry")).toBe(retry);
      state.versionsGate = null;
      hold.resolve();
      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", false);
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(retry);
      });
      expect(within(row).getByTestId("removed-secret-retry")).toBe(retry);
      const sent = harness.paramsOf("environment.secrets.destroy").length;
      expect(sent).toBe(1);

      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(harness.paramsOf("environment.secrets.destroy")).toHaveLength(2);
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

    it("parks focus on the removed row's opener while Retry cleanup is pending, with Retry natively disabled", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const retry = await within(row).findByTestId("removed-secret-retry");
      const hold = openGate();
      state.versionsGate = hold.promise;

      await user.click(retry);

      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", true);
      });
      expect(retry.hasAttribute("aria-disabled")).toBe(false);
      expect(document.activeElement).toBe(
        within(row).getByTestId("removed-secret-row-name"),
      );
      hold.resolve();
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
