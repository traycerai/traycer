import {
  drawn,
  SECRET_2_ID,
  SECRET_EXTRA_ID,
  SECRET_REMOVED_ID,
  SECRET_NEW_ID,
  VERSION_2_ID,
  ADDED_AT,
  TYPED_SECRET,
  BASE_PATH,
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
  openGate,
  plainListReads,
  settled,
  editFirstPattern,
  saveLimits,
  environmentRow,
  servingComputer,
} from "./secrets-page-environment-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authnAnswer,
  personalPoolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { authnSecret } from "@/components/settings/environment/__tests__/team-environment-cloud-handlers";
import {
  openLimitsEditor,
  openRowMenuAction,
  patternValues,
  removalFixture,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { READ_BOUND_MS } from "@/hooks/environment/team/use-bounded-read";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { SECRETS } from "@/components/settings/panels/secrets.definitions";
import { secretRemoveImpactLine } from "@/lib/sandboxes/secrets-page-copy";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import userEvent, { type UserEvent } from "@testing-library/user-event";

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

    it("draws the released form when the server has no capabilities read (404)", async () => {
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({ name: "API_KEY", accessMode: "fixed" }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "ENV_KEY",
            versionId: VERSION_2_ID,
          }),
        ],
        setup: (held) => {
          held.capabilitiesAbsent = true;
        },
      });
      await expectReleasedPage(harness);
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

    it("keeps loading, with no released form, while the environment is unnamed though a list has answered", async () => {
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

      expect(await screen.findByTestId("secrets-loading")).toBeTruthy();
      await drawn();
      expect(screen.queryByTestId("secret-row")).toBeNull();
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByRole("list", { name: "Secrets" })).toBeNull();
      naming.resolve();
    });
  });

  describe("opening", () => {
    /** Every row the page puts in the document, however briefly. */
    function watchRows(): {
      readonly released: () => number;
      readonly environment: () => number;
      readonly modes: () => ReadonlyArray<string | null>;
      readonly stop: () => void;
    } {
      let released = 0;
      let environment = 0;
      const modes: Array<string | null> = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "attributes") modes.push(record.oldValue);
          for (const node of record.addedNodes) {
            if (!(node instanceof Element)) continue;
            const rows = (id: string): Element[] => [
              ...(node.getAttribute("data-testid") === id ? [node] : []),
              ...node.querySelectorAll(`[data-testid="${id}"]`),
            ];
            released += rows("secret-row").length;
            const added = rows("secret-environment-row");
            environment += added.length;
            modes.push(
              ...added.map((row) => row.getAttribute("data-secret-mode")),
            );
          }
        }
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributeFilter: ["data-secret-mode"],
        attributeOldValue: true,
      });
      return {
        released: () => released,
        environment: () => environment,
        modes: () => modes,
        stop: () => observer.disconnect(),
      };
    }

    it.each([
      {
        late: "the capabilities'",
        hold: (held: HarnessState, gate: Promise<void>) => {
          held.capabilitiesGate = gate;
        },
        answered: "environment.secrets.list",
      },
      {
        late: "the list's",
        hold: (held: HarnessState, gate: Promise<void>) => {
          held.plainListGate = gate;
        },
        answered: CAPABILITIES_KEY_HEAD,
      },
    ])(
      "shows one loading state while $late answer is still out, then the final rows once",
      async ({ hold, answered }) => {
        const gate = openGate();
        const rows = watchRows();
        const { harness } = mountSecretsPage({
          source: personalPoolSource(),
          secrets: [makeSecret({ name: "API_KEY" })],
          setup: (held) => hold(held, gate.promise),
        });
        await waitFor(() => {
          const read = harness.queryClient
            .getQueryCache()
            .getAll()
            .find((query) => JSON.stringify(query.queryKey).includes(answered));
          expect(read?.state.status).toBe("success");
        });
        await drawn();
        expect(screen.getByTestId("secrets-loading")).toBeTruthy();

        gate.resolve();
        await environmentRow("API_KEY");
        await settled(harness);
        await drawn();
        rows.stop();

        expect(screen.queryByTestId("secrets-loading")).toBeNull();
        expect(rows.released()).toBe(0);
        expect(rows.environment()).toBe(1);
        expect(rows.modes()).toEqual(["environment"]);
      },
    );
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
      how: "false" | "absent",
    ): Promise<MountedPage> {
      const page = mountSecretsPage({
        source: personalPoolSource(),
        capabilities: { environmentSecretsWrite: false },
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesAbsent = how === "absent";
        },
      });
      await user.click(await screen.findByTestId("secrets-add"));
      await user.click(await screen.findByTestId("secret-kind-option-api_key"));
      fireEvent.change(await screen.findByTestId("secret-form-name"), {
        target: { value: "TYPED_NAME" },
      });
      return page;
    }

    it.each(["false", "absent"] as const)(
      "keeps an open Add dialog and its typed text when a later answer is true, and gives the environment form on the next visit (first answer %s)",
      async (how) => {
        const user = userEvent.setup();
        const page = await mountReleasedWithDraft(user, how);
        page.state.capabilitiesAbsent = false;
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

    it("shows the read failure, never the released form, when the capabilities never answer, and Retry opens the page", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const caps = openGate();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = caps.promise;
        },
      });

      await advance(READ_BOUND_MS - 1);
      expect(screen.getByTestId("secrets-loading")).toBeTruthy();
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
      await advance(1);
      expect(screen.getByTestId("secrets-page-error")).toBeTruthy();
      expect(screen.queryByTestId("secrets-loading")).toBeNull();
      expect(screen.queryByTestId("secret-row")).toBeNull();
      expect(screen.queryByTestId("secret-environment-row")).toBeNull();
      // The deadline has fired; the reads that follow are awaited for real.
      vi.useRealTimers();

      caps.resolve();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await environmentRow("API_KEY");
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
    });

    it("shows the same failure, with no released form and no removed key, when the capabilities read fails, and Retry opens the page", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        capabilitiesFail: true,
        secrets: [makeSecret({ name: "API_KEY" })],
        removed: [
          {
            id: SECRET_REMOVED_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });
      const failure = await screen.findByTestId("secrets-page-error");
      await settled(harness);
      await drawn();
      expect(screen.queryByTestId("secret-row")).toBeNull();
      expect(screen.queryByTestId("secret-environment-row")).toBeNull();
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByText("OLD_KEY")).toBeNull();
      state.capabilitiesFailing = false;

      await user.click(within(failure).getByRole("button", { name: "Retry" }));

      await environmentRow("API_KEY");
      expect(screen.queryByText("OLD_KEY")).toBeNull();
    });
  });

  describe("which keys the page lists", () => {
    it("lists an ordinary key and leaves out a harness, a connector and a provider key, and every removed key", async () => {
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
          makeSecret({ secretId: "just-removed", name: "JUST_REMOVED_KEY" }),
        ],
        removed: [
          {
            id: SECRET_REMOVED_ID,
            name: "OLD_HARNESS_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
          // Removed while the server read its list: it is in both parts.
          {
            id: "just-removed",
            name: "JUST_REMOVED_KEY",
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
      expect(screen.queryByText("OLD_HARNESS_KEY")).toBeNull();
      expect(screen.queryByText("JUST_REMOVED_KEY")).toBeNull();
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
});
