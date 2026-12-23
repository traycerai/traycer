import {
  ENV,
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_REMOVED_ID,
  SECRET_NEW_ID,
  VERSION_1_ID,
  VERSION_2_ID,
  VERSION_NEW_ID,
  ADDED_AT,
  TYPED_SECRET,
  LIST_KEY,
  CAPABILITIES_KEY,
  CREATE_KEY,
  accessPutKey,
  ACCESS_LIST_KEY_HEAD,
  FAILED_DELIVERY,
  EXAMPLE_NETWORK_ALLOW,
  type HarnessState,
  asInput,
  makeSecret,
  teamSource,
  createRoleStore,
  setRole,
  setRoleUnknown,
  mountSecretsPage,
  asksForAccess,
  failCalls,
  capabilityReads,
  refreshCapabilities,
  drawn,
  refreshedAndDrawn,
  accessReads,
  openGate,
  plainListReads,
  pollList,
  settled,
  typeNameAndValue,
  saveNewKey,
  editFirstPattern,
  saveLimits,
  expandedUsage,
  rowOf,
  environmentRow,
  mountOne,
} from "./secrets-page-environment-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import {
  authnAnswer,
  personalPoolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  holdCall,
  holdingNotifications,
  openLimitsEditor,
  openRowMenuAction,
  patternValues,
  removalFixture,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";
import {
  REMOVED_SECRETS_CLEANUP,
  SECRETS_READ_ONLY_LABEL,
} from "@/lib/sandboxes/secrets-page-copy";
import { useAuthStore } from "@/stores/auth/auth-store";

describe("Secrets page where the environment takes keys by name", () => {
  describe("reading each key's mode", () => {
    it("shows the read-failure banner when the access read fails and Retry reads again", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne([]);
      const failing = failCalls(harness, LIST_KEY, asksForAccess);

      const banner = await screen.findByTestId("secrets-page-error");
      await waitFor(() => {
        expect(banner.getAttribute("role")).toBe("alert");
      });
      expect(rowOf("API_KEY").getAttribute("data-secret-mode")).toBe("unknown");
      const readsBefore = accessReads(harness);
      failing.stop();
      await user.click(within(banner).getByRole("button", { name: "Retry" }));

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-page-error")).toBeNull();
      });
      expect(accessReads(harness)).toBeGreaterThan(readsBefore);
      await environmentRow("API_KEY");
    });

    it("keeps a key's mode through a later failed read", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      failCalls(harness, LIST_KEY, asksForAccess);

      await openRowMenuAction(user, row, "secret-row-domain-limits");
      await screen.findByTestId("secrets-page-error");

      expect(rowOf("API_KEY").getAttribute("data-secret-mode")).toBe(
        "environment",
      );
    });

    it("holds the delivery Retry while the limits may be stale", async () => {
      const user = userEvent.setup();
      const { state, harness } = mountOne(["a.example"]);
      state.delivery = FAILED_DELIVERY;
      const row = await environmentRow("API_KEY");
      await saveLimits(user, row, "b.example");
      const retry = await within(row).findByTestId("secret-row-delivery-retry");
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      failCalls(harness, LIST_KEY, asksForAccess);

      const panel = await within(
        await (async () => {
          await openRowMenuAction(user, row, "secret-row-domain-limits");
          return row;
        })(),
      ).findByTestId("secret-row-access-panel");
      await user.click(within(panel).getByTestId("secret-access-cancel"));

      await waitFor(() => {
        expect(
          within(row)
            .getByTestId("secret-row-delivery-retry")
            .hasAttribute("disabled"),
        ).toBe(true);
      });
    });

    it("asks again after a save moves the list, and not when the list is read unchanged", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      const panel = await openLimitsEditor(user, row);
      const before = accessReads(harness);
      await editFirstPattern(user, panel, "b.example");
      await user.click(within(panel).getByTestId("secret-access-save"));
      await waitFor(() => {
        expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
      });
      const usage = await expandedUsage(user, row);
      await waitFor(() => {
        expect(usage.textContent).toContain("Only b.example");
      });
      const settled = accessReads(harness);
      expect(settled).toBeGreaterThan(before);

      const listReads = plainListReads(harness);
      await pollList(harness);
      await waitFor(() => {
        expect(plainListReads(harness)).toBeGreaterThan(listReads);
      });
      expect(accessReads(harness)).toBe(settled);
    });

    it("drafts the limits from a read taken when Domain limits opens", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      // Changed elsewhere, without moving the list's own stamp.
      state.secrets = state.secrets.map((entry) => ({
        ...entry,
        patterns: ["ext.example"],
        accessRevision: 2,
      }));

      const panel = await openLimitsEditor(user, row);
      expect(patternValues(panel)).toEqual(["ext.example"]);
    });
  });

  describe("which row each key's mode selects", () => {
    it("draws a fixed key, an environment key and an uncovered key in the same row, each in its own mode", async () => {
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
            name: "ENV_KEY",
            versionId: VERSION_2_ID,
          }),
          makeSecret({
            secretId: SECRET_NEW_ID,
            name: "NEW_KEY",
            versionId: VERSION_NEW_ID,
          }),
        ],
        setup: (state) => {
          state.uncoveredIds = [SECRET_NEW_ID];
        },
      });

      await environmentRow("ENV_KEY");
      await waitFor(() => {
        expect(rowOf("FIXED_KEY").getAttribute("data-secret-mode")).toBe(
          "fixed",
        );
      });
      expect(screen.queryByTestId("secret-row")).toBeNull();
      const neutral = rowOf("NEW_KEY");
      expect(neutral.getAttribute("data-secret-mode")).toBe("unknown");
      expect(
        within(neutral)
          .getByTestId("secret-row-menu")
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });

    it("keeps a key a bare answer lists neutral, and never treats it as fixed", async () => {
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (state) => {
          state.bareAccessIds = [SECRET_1_ID];
        },
      });
      await waitFor(() => {
        expect(accessReads(harness)).toBeGreaterThan(0);
        expect(harness.queryClient.isFetching()).toBe(0);
      });

      const row = rowOf("API_KEY");
      expect(row.getAttribute("data-secret-mode")).toBe("unknown");
      expect(
        within(row)
          .getByTestId("secret-row-menu")
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(screen.queryByTestId("secret-row")).toBeNull();
    });

    it("keeps a key's mode and its open limits editor, with Save disabled, when a later answer lists it bare", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);

      state.bareAccessIds = [SECRET_1_ID];
      state.secrets = state.secrets.map((entry) => ({
        ...entry,
        updatedAt: entry.updatedAt + 1,
      }));
      await pollList(harness);

      await waitFor(() => {
        expect(
          within(panel)
            .getByTestId("secret-access-save")
            .hasAttribute("disabled"),
        ).toBe(true);
      });
      expect(rowOf("API_KEY").getAttribute("data-secret-mode")).toBe(
        "environment",
      );
      expect(within(row).getByTestId("secret-row-access-panel")).toBe(
        panel.closest("[data-testid='secret-row-access-panel']"),
      );
      expect(screen.queryByTestId("secret-row")).toBeNull();
    });
  });

  describe("when the access read is asked again by itself", () => {
    it("reads once more when the list moved during the first read, and only once", async () => {
      const gate = openGate();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "FIRST_KEY" })],
        setup: (held) => {
          held.accessGate = gate.promise;
          held.emptyNextAccessRead = true;
        },
      });
      await waitFor(() => {
        expect(accessReads(harness)).toBe(1);
      });
      state.secrets = [
        ...state.secrets,
        makeSecret({
          secretId: SECRET_2_ID,
          name: "SECOND_KEY",
          versionId: VERSION_2_ID,
        }),
      ];
      await pollList(harness);
      await waitFor(() => {
        expect(rowOf("SECOND_KEY")).toBeTruthy();
      });

      gate.resolve();
      await environmentRow("SECOND_KEY");
      await environmentRow("FIRST_KEY");
      expect(accessReads(harness)).toBe(2);
    });

    it("sends exactly one read when the list is loaded before the writer turns on", async () => {
      const gate = openGate();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });
      await screen.findByRole("list", { name: "Secrets" });
      gate.resolve();
      await environmentRow("API_KEY");
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(accessReads(harness)).toBe(1);

      const listReads = plainListReads(harness);
      await pollList(harness);
      await waitFor(() => {
        expect(plainListReads(harness)).toBeGreaterThan(listReads);
      });
      expect(accessReads(harness)).toBe(1);
    });

    it("draws the released form when a cached true meets a session that cannot ask, and reads access once on a later visit with the session restored", async () => {
      const page = mountOne(["a.example"]);
      const { harness } = page;
      await environmentRow("API_KEY");
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      page.unmount();

      let fetchStarts = 0;
      const stopWatching = harness.queryClient
        .getQueryCache()
        .subscribe((event) => {
          if (
            event.type === "updated" &&
            event.action.type === "fetch" &&
            JSON.stringify(event.query.queryKey).includes(ACCESS_LIST_KEY_HEAD)
          ) {
            fetchStarts += 1;
          }
        });
      useAuthStore.setState({ status: "unverified" });
      page.remount();
      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(screen.getByTestId("secrets-add")).toBeTruthy();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      await pollList(harness);
      await pollList(harness);
      expect(fetchStarts).toBe(0);

      useAuthStore.setState({ status: "signed-in" });
      page.remount();
      await environmentRow("API_KEY");
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(fetchStarts).toBe(1);
      await pollList(harness);
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(fetchStarts).toBe(1);
      stopWatching();
    });

    it("reads once, and drops Failed, when a Retry is refused as stale with the list held", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      state.delivery = FAILED_DELIVERY;
      const row = await environmentRow("API_KEY");
      await saveLimits(user, row, "b.example");
      const retry = await within(row).findByTestId("secret-row-delivery-retry");
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      // Another editor has changed the limits since.
      state.nextStale = {
        code: "secret_access_stale",
        message: "server words",
        patterns: ["c.example"],
        accessRevision: 3,
      };
      const listHold = openGate();
      state.plainListGate = listHold.promise;
      const before = accessReads(harness);

      await user.click(retry);
      await waitFor(() => {
        expect(
          within(row).queryByTestId("secret-row-delivery-failed"),
        ).toBeNull();
      });
      const usage = await expandedUsage(user, row);
      await waitFor(() => {
        expect(usage.textContent).toContain("Only c.example");
      });
      expect(accessReads(harness)).toBe(before + 1);
      listHold.resolve();
    });

    it("reads at once when a write answers, without waiting for the list", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      state.delivery = FAILED_DELIVERY;
      const listHold = openGate();
      const accessHold = openGate();
      const before = accessReads(harness);
      await editFirstPattern(user, panel, "b.example");
      state.plainListGate = listHold.promise;
      state.accessGate = accessHold.promise;
      await user.click(within(panel).getByTestId("secret-access-save"));

      await waitFor(() => {
        expect(accessReads(harness)).toBe(before + 1);
      });
      expect(state.putBodies).toHaveLength(1);
      expect(
        within(row).getByTestId("secret-row-status").textContent,
      ).not.toContain("Applying");
      const retry = await within(row).findByTestId("secret-row-delivery-retry");
      expect(retry.hasAttribute("disabled")).toBe(true);

      accessHold.resolve();
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      await user.click(retry);
      await waitFor(() => {
        expect(state.putBodies).toHaveLength(2);
      });
      expect(state.putBodies[1]?.body).toEqual({
        accessRevision: 2,
        destinationPatterns: ["b.example"],
      });
      listHold.resolve();
    });
  });

  describe("who sees the list read-only", () => {
    function poolSourceWith(
      overrides: Partial<{
        effectiveRole: "viewer" | null;
        transportReadOnly: true;
      }>,
    ): ConfigurationSource {
      const personal = personalPoolSource();
      if (personal.kind !== "pool") throw new Error("Expected a pool source");
      return { ...personal, ...overrides };
    }

    it("gives a viewer the released names list, with no environment list and no Read only badge", async () => {
      const { harness } = mountSecretsPage({
        source: poolSourceWith({ effectiveRole: "viewer" }),
        capabilities: { environmentSecretsWrite: false },
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });
      await settled(harness);
      await drawn();
      expect(screen.getByRole("list", { name: "Secrets" })).toBeTruthy();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-list")).toBeNull();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    it("claims no emptiness while the role is still unknown", async () => {
      const { harness } = mountSecretsPage({
        source: poolSourceWith({
          effectiveRole: null,
          transportReadOnly: true,
        }),
        secrets: [],
        renderMode: "page",
      });

      await settled(harness);
      await drawn();
      expect(screen.queryByTestId("secrets-none")).toBeNull();
    });

    it("says No secrets. to a reader once the list has answered empty, and not before", async () => {
      const listHold = openGate();
      mountSecretsPage({
        source: poolSourceWith({ transportReadOnly: true }),
        secrets: [],
        renderMode: "page",
        setup: (state) => {
          state.plainListGate = listHold.promise;
        },
      });

      await screen.findByTestId("secrets-read-only");
      expect(screen.queryByTestId("secrets-none")).toBeNull();

      listHold.resolve();
      expect((await screen.findByTestId("secrets-none")).textContent).toBe(
        "No secrets.",
      );
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });

    it("reads the same rows with the Read only badge, no Add, no menu and no Retry cleanup for a writer on a read-only computer", async () => {
      const user = userEvent.setup();
      mountSecretsPage({
        source: poolSourceWith({ transportReadOnly: true }),
        secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
        renderMode: "page",
      });

      const row = await environmentRow("API_KEY");
      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(screen.queryByTestId("secret-row")).toBeNull();
      expect(within(row).queryByTestId("secret-row-menu")).toBeNull();
      expect((await expandedUsage(user, row)).textContent).toContain(
        "Only a.example",
      );

      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const removed = await screen.findByTestId("removed-secret-row");
      await user.click(within(removed).getByTestId("removed-secret-row-name"));
      await within(removed).findByTestId("removed-secret-row-opened");
      expect(within(removed).queryByTestId("removed-secret-retry")).toBeNull();
    });
  });

  describe("answers that arrive in the background", () => {
    let outside: HTMLInputElement | null = null;
    function focusOutside(): HTMLInputElement {
      const input = document.createElement("input");
      document.body.append(input);
      input.focus();
      outside = input;
      return input;
    }
    afterEach(() => {
      outside?.remove();
      outside = null;
    });

    it("redraws the limits editor from the server's limits on a 409 and leaves focus where it was", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      state.nextStale = {
        code: "secret_access_stale",
        message: "Limits changed.",
        patterns: ["theirs.example"],
        accessRevision: 2,
      };
      const held = holdCall(harness, accessPutKey(SECRET_1_ID), 0);
      await user.click(within(panel).getByTestId("secret-access-save"));
      await held.reached;
      const elsewhere = focusOutside();

      held.release();

      await waitFor(() => {
        expect(
          patternValues(screen.getByTestId("secret-row-access-panel")),
        ).toEqual(["theirs.example"]);
      });
      await settled(harness);
      expect(document.activeElement).toBe(elsewhere);
    });

    it("leaves focus on the page when a row's control was blurred on purpose and a refresh then removes that row", async () => {
      const { harness, state } = mountSecretsPage({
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
      const menu = within(await environmentRow("KEY_A")).getByTestId(
        "secret-row-menu",
      );
      act(() => {
        menu.focus();
      });
      expect(document.activeElement).toBe(menu);
      act(() => {
        menu.blur();
      });
      expect(document.activeElement).toBe(document.body);
      await Promise.resolve();
      state.secrets = [makeSecret({ name: "KEY_B", secretId: SECRET_2_ID })];

      await pollList(harness);

      await waitFor(() => {
        expect(screen.queryByText("KEY_A")).toBeNull();
      });
      expect(document.activeElement).toBe(document.body);
    });

    it("moves focus on to Add secret when a refresh removes the row whose control still holds focus", async () => {
      const { harness, state } = mountSecretsPage({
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
      const menu = within(await environmentRow("KEY_A")).getByTestId(
        "secret-row-menu",
      );
      act(() => {
        menu.focus();
      });
      state.secrets = [makeSecret({ name: "KEY_B", secretId: SECRET_2_ID })];

      await pollList(harness);

      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByTestId("secrets-add"));
      });
    });

    it("opens Add without taking focus when a refresh empties the list", async () => {
      const { harness, state } = mountOne([]);
      await environmentRow("API_KEY");
      const elsewhere = focusOutside();
      state.secrets = [];

      await pollList(harness);

      await screen.findByTestId("secrets-inline-add");
      expect(document.activeElement).toBe(elsewhere);
    });

    it("puts focus on the page when the header's Add secret goes because a refresh emptied the list", async () => {
      const { harness, state } = mountOne([]);
      await environmentRow("API_KEY");
      screen.getByTestId("secrets-add").focus();
      state.secrets = [];

      await pollList(harness);

      await screen.findByTestId("secrets-inline-add");
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(document.activeElement).toBe(screen.getByTestId("secrets-page"));
    });

    it("mounts no editor, offer or focus move when rights return after a read-only spell", async () => {
      const user = userEvent.setup();
      const roleStore = createRoleStore();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        roleStore,
      });
      await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await saveNewKey(user, editor, "API_KEY");
      await within(editor).findByTestId("secret-editor-replace-instead");
      const elsewhere = focusOutside();

      setRoleUnknown(roleStore, true);
      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      setRoleUnknown(roleStore, false);

      await waitFor(() => {
        expect(screen.getByTestId("secrets-add")).toBeTruthy();
      });
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(screen.queryByTestId("secret-inline-editor")).toBeNull();
      expect(screen.queryByTestId("secret-editor-replace-instead")).toBeNull();
      expect(document.activeElement).toBe(elsewhere);
    });

    it("keeps a fresh Add form blank when an older create's name-taken answer lands after rights went and came back", async () => {
      const user = userEvent.setup();
      const roleStore = createRoleStore();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        roleStore,
      });
      await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      const held = holdCall(harness, CREATE_KEY, 0);
      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "API_KEY",
      );
      await held.reached;

      setRoleUnknown(roleStore, true);
      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      setRoleUnknown(roleStore, false);
      await user.click(await screen.findByTestId("secrets-add"));
      held.release();
      await settled(harness);

      const fresh = screen.getByTestId("secrets-inline-add");
      expect(
        within(fresh).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();
      expect(within(fresh).queryByTestId("secret-editor-problem")).toBeNull();
      expect(
        asInput(within(fresh).getByTestId("secret-editor-name")).value,
      ).toBe("");
      expect(
        asInput(within(fresh).getByTestId("secret-editor-value")).value,
      ).toBe("");
    });

    it("keeps a fresh Add form open, and still reads the list, when an older create is accepted after rights went and came back", async () => {
      const user = userEvent.setup();
      const roleStore = createRoleStore();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        roleStore,
      });
      await environmentRow("API_KEY");
      await settled(harness);
      const reads = plainListReads(harness);
      await user.click(await screen.findByTestId("secrets-add"));
      const held = holdCall(harness, CREATE_KEY, 0);
      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "NEW_KEY",
      );
      await held.reached;

      setRoleUnknown(roleStore, true);
      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      setRoleUnknown(roleStore, false);
      await user.click(await screen.findByTestId("secrets-add"));
      held.release();

      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      await environmentRow("NEW_KEY");
      expect(screen.getByTestId("secrets-inline-add")).toBeTruthy();
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("focuses the name field when Add secret is pressed", async () => {
      const user = userEvent.setup();
      mountOne([]);
      await environmentRow("API_KEY");

      await user.click(await screen.findByTestId("secrets-add"));

      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByTestId("secret-editor-name"),
        );
      });
    });

    it.each([
      { action: "secret-row-replace", control: "secret-editor-value" },
      {
        action: "secret-row-domain-limits",
        control: "secret-access-pattern-input",
      },
    ] as const)(
      "focuses the panel's control after the person chooses $action from the menu",
      async ({ action, control }) => {
        const user = userEvent.setup();
        mountOne(["a.example"]);
        const row = await environmentRow("API_KEY");

        await openRowMenuAction(user, row, action);

        await waitFor(() => {
          expect(document.activeElement?.getAttribute("data-testid")).toBe(
            control,
          );
        });
      },
    );
  });

  describe("a viewer whose server says environment keys are on", () => {
    const viewerSource = (): ConfigurationSource => teamSource("viewer");
    const VIEWER_ON = {
      environmentSecretsWrite: false,
      environmentSecretsEnabled: true,
      networkPolicy: null,
    } as const;
    const writes = (harness: TeamPageHarness) =>
      harness.cloudRequests.filter((request) => request.method !== "GET");

    it("draws the new list read-only, with the rows, the status line and the opened details an editor sees, and nothing to press that writes", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
        renderMode: "page",
      });

      const row = await environmentRow("API_KEY");
      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      await waitFor(() => {
        expect(accessReads(harness)).toBeGreaterThan(0);
      });
      expect((await expandedUsage(user, row)).textContent).toContain(
        "Only a.example",
      );
      expect(screen.getByTestId("secrets-removed-status").textContent).toBe(
        REMOVED_SECRETS_CLEANUP,
      );
      await user.click(screen.getByTestId("secrets-removed-toggle"));
      const removed = await screen.findByTestId("removed-secret-row");
      await user.click(within(removed).getByTestId("removed-secret-row-name"));
      await within(removed).findByTestId("removed-secret-row-opened");

      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      expect(screen.queryByTestId("secret-row-delivery-retry")).toBeNull();
      expect(screen.queryByTestId("removed-secret-retry")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });

    it("says No secrets. on an empty list and mounts no editor", async () => {
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [],
        renderMode: "page",
      });

      expect((await screen.findByTestId("secrets-none")).textContent).toBe(
        "No secrets.",
      );
      // The new list's read-only page, not the names list: it says so, asks
      // for each key's access, and offers no Add.
      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      await waitFor(() => {
        expect(accessReads(harness)).toBeGreaterThan(0);
      });
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-inline-editor")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });

    it("sends no write when it presses every control it has", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [
          makeSecret({ name: "API_KEY", patterns: ["a.example"] }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "FIXED_KEY",
            versionId: VERSION_2_ID,
            accessMode: "fixed",
            accessRevision: 0,
            destinations: ["api.stripe.com"],
          }),
        ],
        removed: [
          {
            id: SECRET_REMOVED_ID,
            name: "OLD_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
        renderMode: "page",
      });
      await environmentRow("API_KEY");
      await waitFor(() => {
        expect(rowOf("FIXED_KEY").getAttribute("data-secret-mode")).toBe(
          "fixed",
        );
      });

      expect(
        (await expandedUsage(user, rowOf("FIXED_KEY"))).textContent,
      ).toContain("api.stripe.com");
      for (const name of ["API_KEY", "FIXED_KEY"]) {
        await user.click(within(rowOf(name)).getByTestId("secret-row-name"));
        await user.click(within(rowOf(name)).getByTestId("secret-row-name"));
      }
      await user.click(screen.getByTestId("secrets-removed-toggle"));
      const removed = await screen.findByTestId("removed-secret-row");
      await user.click(within(removed).getByTestId("removed-secret-row-name"));
      await settled(harness);

      expect(writes(harness)).toEqual([]);
      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
    });

    it("sends no write when it presses the list's read Retry", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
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
      await settled(harness);
      expect(writes(harness)).toEqual([]);
    });

    const HIDDEN_KEYS = [
      makeSecret({ name: "API_KEY" }),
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
    ];

    it("lists neither a harness nor a connector key, before the capabilities answer and after", async () => {
      const gate = openGate();
      mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: HIDDEN_KEYS,
        renderMode: "page",
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });

      // The first render, with the capabilities still held.
      const names = await screen.findByRole("list", { name: "Secrets" });
      expect(within(names).getByText("API_KEY")).toBeTruthy();
      expect(screen.queryByText("HARNESS_KEY")).toBeNull();
      expect(screen.queryByText("CONNECTOR_KEY")).toBeNull();

      gate.resolve();
      await environmentRow("API_KEY");
      expect(screen.queryByText("HARNESS_KEY")).toBeNull();
      expect(screen.queryByText("CONNECTOR_KEY")).toBeNull();
    });

    it.each([
      {
        why: "an old server's answer",
        capabilities: { environmentSecretsWrite: false },
      },
      {
        why: "enabled false",
        capabilities: {
          environmentSecretsWrite: false,
          environmentSecretsEnabled: false,
        },
      },
    ])(
      "hides a harness and a connector key while the capabilities are held, and lists them once $why confirms the released form",
      async ({ capabilities }) => {
        const gate = openGate();
        const { harness } = mountSecretsPage({
          source: personalPoolSource(),
          capabilities,
          secrets: HIDDEN_KEYS,
          setup: (held) => {
            held.capabilitiesGate = gate.promise;
          },
        });

        const names = await screen.findByRole("list", { name: "Secrets" });
        expect(within(names).getByText("API_KEY")).toBeTruthy();
        expect(screen.queryByText("HARNESS_KEY")).toBeNull();
        expect(screen.queryByText("CONNECTOR_KEY")).toBeNull();

        gate.resolve();
        await waitFor(() => {
          expect(screen.getAllByTestId("secret-row")).toHaveLength(3);
        });
        await settled(harness);
        expect(screen.getByText("HARNESS_KEY")).toBeTruthy();
        expect(screen.getByText("CONNECTOR_KEY")).toBeTruthy();
      },
    );

    it("claims no empty list while the capabilities are held, and says No secrets. once a viewer's form is chosen", async () => {
      const gate = openGate();
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: { environmentSecretsWrite: false },
        secrets: [],
        renderMode: "page",
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });
      // The list has answered; the held capabilities are all that is out.
      await waitFor(() => {
        expect(plainListReads(harness)).toBe(1);
        expect(harness.queryClient.isFetching()).toBe(1);
      });
      expect(screen.queryByTestId("secrets-none")).toBeNull();

      gate.resolve();

      expect((await screen.findByTestId("secrets-none")).textContent).toBe(
        "No secrets.",
      );
    });

    it("keeps a removed harness key's removed state while the capabilities are held", async () => {
      const gate = openGate();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_REMOVED_ID,
            name: "OLD_HARNESS_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });

      expect(await screen.findByText("OLD_HARNESS_KEY")).toBeTruthy();
      gate.resolve();
    });

    it("reads a stale editor role as read-only when the server says write is off", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: teamSource("editor"),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      const row = await environmentRow("API_KEY");
      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      await user.click(within(row).getByTestId("secret-row-name"));
      await settled(harness);
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      expect(writes(harness)).toEqual([]);
    });

    it("stays read-only while the promoted viewer's second capabilities read is held, then draws Add and the menus on write true", async () => {
      const roleStore = createRoleStore();
      const { harness, state } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        roleStore,
      });
      await environmentRow("API_KEY");
      await screen.findByTestId("secrets-read-only");
      await settled(harness);
      // The refusal as it stands before the promotion.
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      const asked = capabilityReads(harness);
      // The first capabilities read from here on is the promotion's.
      const held = holdCall(harness, CAPABILITIES_KEY, 0);

      setRole(roleStore, "editor");
      await held.reached;

      expect(capabilityReads(harness)).toBe(asked + 1);
      expect(screen.getByTestId("secrets-read-only")).toBeTruthy();
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();

      state.capabilities = {
        environmentSecretsWrite: true,
        environmentSecretsEnabled: true,
        networkPolicy: { mode: "enforce", allow: [...EXAMPLE_NETWORK_ALLOW] },
      };
      held.release();

      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(
        within(rowOf("API_KEY")).getByTestId("secret-row-menu"),
      ).toBeTruthy();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    it("turns a writer's list read-only when the role becomes viewer", async () => {
      const roleStore = createRoleStore();
      mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        roleStore,
      });
      const row = await environmentRow("API_KEY");
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(within(row).getByTestId("secret-row-menu")).toBeTruthy();

      setRole(roleStore, "viewer");

      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(
        within(rowOf("API_KEY")).queryByTestId("secret-row-menu"),
      ).toBeNull();
    });

    it("keeps a writer writable when a later capabilities refresh fails", async () => {
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });
      const row = await environmentRow("API_KEY");
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      state.capabilitiesFailing = true;

      await refreshCapabilities(harness);
      await settled(harness);

      expect(screen.getByTestId("secrets-add")).toBeTruthy();
      expect(within(row).getByTestId("secret-row-menu")).toBeTruthy();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    it.each([
      { why: "an old server's answer", capabilities: {} },
      {
        why: "enabled false",
        capabilities: { environmentSecretsEnabled: false },
      },
    ])("keeps the names list for $why", async ({ capabilities }) => {
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: {
          environmentSecretsWrite: false,
          networkPolicy: null,
          ...capabilities,
        },
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });
      await settled(harness);
      await drawn();
      expect(screen.getByRole("list", { name: "Secrets" })).toBeTruthy();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-list")).toBeNull();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    it.each([
      {
        why: "a writer on a server that sends the field",
        capabilities: { environmentSecretsEnabled: true },
      },
      { why: "a writer on an old server", capabilities: {} },
    ])("keeps the editable list for $why", async ({ capabilities }) => {
      mountSecretsPage({
        source: personalPoolSource(),
        capabilities,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      const row = await environmentRow("API_KEY");
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(within(row).getByTestId("secret-row-menu")).toBeTruthy();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    const REFUSES_VIEWER = {
      environmentSecretsWrite: false,
      environmentSecretsEnabled: true,
      networkPolicy: null,
    } as const;

    it("sends no destroy when Retry cleanup's versions read is still out as the capabilities refuse the viewer", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
        renderMode: "page",
      });
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const retry = await within(row).findByTestId("removed-secret-retry");
      await settled(harness);
      const hold = openGate();
      state.versionsGate = hold.promise;

      await user.click(retry);
      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", true);
      });
      state.capabilities = REFUSES_VIEWER;
      await refreshCapabilities(harness);
      await drawn();
      state.versionsGate = null;
      hold.resolve();
      await settled(harness);

      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
      expect(screen.getByTestId("secrets-read-only")).toBeTruthy();
    });

    it("sends no destroy for a row's Remove pressed after the capabilities refused the viewer but before the page drew it", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });
      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-remove");
      const confirm = await screen.findByTestId("secret-remove-confirm");
      await waitFor(() => {
        expect(confirm.hasAttribute("disabled")).toBe(false);
      });
      await settled(harness);
      state.capabilities = REFUSES_VIEWER;

      await holdingNotifications(async () => {
        await refreshCapabilities(harness);
        act(() => {
          fireEvent.click(confirm);
        });
      });
      await settled(harness);

      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
    });

    it("sends no create for an Add Save pressed after the capabilities refused the viewer but before the page drew it", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });
      await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await typeNameAndValue(user, editor, "NEW_KEY");
      const save = within(editor).getByTestId("secret-editor-submit");
      await settled(harness);
      state.capabilities = REFUSES_VIEWER;

      await holdingNotifications(async () => {
        await refreshCapabilities(harness);
        act(() => {
          fireEvent.click(save);
        });
      });
      await settled(harness);

      expect(state.createBodies).toEqual([]);
    });

    /** Answers that say nothing about this viewer: they refuse and allow no one. */
    const NEUTRAL_ANSWERS: ReadonlyArray<{
      readonly why: string;
      readonly answer: (harness: TeamPageHarness, state: HarnessState) => void;
    }> = [
      {
        why: "enabled false",
        answer: (_harness: TeamPageHarness, state: HarnessState) => {
          state.capabilities = {
            environmentSecretsWrite: false,
            environmentSecretsEnabled: false,
            networkPolicy: null,
          };
        },
      },
      {
        why: "an old server's answer",
        answer: (_harness: TeamPageHarness, state: HarnessState) => {
          state.capabilities = {
            environmentSecretsWrite: false,
            networkPolicy: null,
          };
        },
      },
      {
        why: "no capabilities route (404)",
        answer: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(CAPABILITIES_KEY, () =>
            authnAnswer(404, { code: "not_found", error: "Not found" }),
          );
        },
      },
    ];

    it.each(NEUTRAL_ANSWERS)(
      "keeps an open Add form and its draft when the capabilities refresh to $why",
      async ({ answer }) => {
        const user = userEvent.setup();
        const { harness, state } = mountSecretsPage({
          source: teamSource("editor"),
          secrets: [makeSecret({ name: "API_KEY" })],
          renderMode: "page",
        });
        await environmentRow("API_KEY");
        await user.click(await screen.findByTestId("secrets-add"));
        const editor = screen.getByTestId("secrets-inline-add");
        await typeNameAndValue(user, editor, "DRAFT_KEY");
        answer(harness, state);

        await refreshedAndDrawn(harness);

        const kept = screen.getByTestId("secrets-inline-add");
        expect(kept).toBe(editor);
        expect(
          asInput(within(kept).getByTestId("secret-editor-name")).value,
        ).toBe("DRAFT_KEY");
        expect(
          asInput(within(kept).getByTestId("secret-editor-value")).value,
        ).toBe(TYPED_SECRET);
        expect(screen.queryByTestId("secrets-read-only")).toBeNull();
      },
    );

    it("sends one capabilities read when a viewer is promoted, through the real panel", async () => {
      const roleStore = createRoleStore();
      const { harness, state } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        roleStore,
      });
      await environmentRow("API_KEY");
      await screen.findByTestId("secrets-read-only");
      await settled(harness);
      // The refusal as it stands before the promotion.
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      const asked = capabilityReads(harness);
      state.capabilities = {
        environmentSecretsWrite: true,
        environmentSecretsEnabled: true,
        networkPolicy: { mode: "enforce", allow: [...EXAMPLE_NETWORK_ALLOW] },
      };

      setRole(roleStore, "editor");
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(asked + 1);
      });
      await settled(harness);

      expect(capabilityReads(harness)).toBe(asked + 1);
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(
        within(rowOf("API_KEY")).getByTestId("secret-row-menu"),
      ).toBeTruthy();
    });

    it.each(NEUTRAL_ANSWERS)(
      "keeps a stale editor read-only when the capabilities refresh to $why after refusing the viewer",
      async ({ answer }) => {
        const { harness, state } = mountSecretsPage({
          source: teamSource("editor"),
          capabilities: REFUSES_VIEWER,
          secrets: [makeSecret({ name: "API_KEY" })],
          renderMode: "page",
        });
        await environmentRow("API_KEY");
        await screen.findByTestId("secrets-read-only");
        expect(screen.queryByTestId("secrets-add")).toBeNull();
        await settled(harness);
        answer(harness, state);

        await refreshedAndDrawn(harness);

        expect(screen.getByTestId("secrets-read-only")).toBeTruthy();
        expect(screen.queryByTestId("secrets-add")).toBeNull();
        expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      },
    );

    it("sends no destroy for a pending Retry cleanup across a refusal followed by a neutral answer", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
        renderMode: "page",
      });
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const retry = await within(row).findByTestId("removed-secret-retry");
      await settled(harness);
      const hold = openGate();
      state.versionsGate = hold.promise;

      await user.click(retry);
      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", true);
      });
      state.capabilities = REFUSES_VIEWER;
      await refreshCapabilities(harness);
      await drawn();
      state.capabilities = {
        environmentSecretsWrite: false,
        environmentSecretsEnabled: false,
        networkPolicy: null,
      };
      await refreshCapabilities(harness);
      await drawn();
      state.versionsGate = null;
      hold.resolve();
      await settled(harness);

      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
    });

    it("loses the released form's Add and edit controls when a later refresh denies the viewer", async () => {
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        setup: (held) => {
          held.capabilitiesFailing = true;
        },
      });
      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(screen.getByTestId("secret-row-replace")).toBeTruthy();
      expect(screen.getByTestId("secret-row-remove")).toBeTruthy();
      state.capabilitiesFailing = false;
      state.capabilities = REFUSES_VIEWER;

      await refreshedAndDrawn(harness);

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-add")).toBeNull();
      });
      expect(screen.queryByTestId("secret-row-replace")).toBeNull();
      expect(screen.queryByTestId("secret-row-remove")).toBeNull();
    });

    /** A stale editor on the released form: the first capabilities read failed. */
    function mountReleasedStaleEditor() {
      return mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        setup: (held) => {
          held.capabilitiesFailing = true;
        },
      });
    }

    it("sends no replace for the released form's Replace pressed after an explicit denial was cached but before the page drew it", async () => {
      const { harness, state } = mountReleasedStaleEditor();
      fireEvent.click(await screen.findByTestId("secret-row-replace"));
      fireEvent.change(await screen.findByTestId("replace-secret-value"), {
        target: { value: TYPED_SECRET },
      });
      const confirm = await screen.findByTestId("replace-secret-confirm");
      await settled(harness);
      state.capabilitiesFailing = false;
      state.capabilities = REFUSES_VIEWER;

      await holdingNotifications(async () => {
        await refreshCapabilities(harness);
        act(() => {
          fireEvent.click(confirm);
        });
      });
      await settled(harness);

      expect(state.replaceBodies).toEqual([]);
    });

    it("sends no verify for the released row's Verify pressed after an explicit denial was cached but before the page drew it", async () => {
      const { harness, state } = mountReleasedStaleEditor();
      await screen.findByTestId("secret-row");
      fireEvent.click(screen.getByRole("button", { name: "Details" }));
      const verify = await screen.findByTestId("secret-row-verify");
      await settled(harness);
      state.capabilitiesFailing = false;
      state.capabilities = REFUSES_VIEWER;

      await holdingNotifications(async () => {
        await refreshCapabilities(harness);
        act(() => {
          fireEvent.click(verify);
        });
      });
      await settled(harness);

      expect(harness.paramsOf("environment.secrets.verify")).toEqual([]);
    });

    it("removes the version its preview names when the list advances to v2 over a cached versions read that still shows v1 current", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountReleasedStaleEditor();
      await screen.findByTestId("secret-row");
      await settled(harness);
      state.secrets = [
        makeSecret({ name: "API_KEY", versionId: VERSION_2_ID }),
      ];
      await pollList(harness);
      await settled(harness);

      await user.click(screen.getByTestId("secret-row-remove"));
      const dialog = await screen.findByTestId("confirm-destructive-dialog");
      await waitFor(() => {
        expect(dialog.textContent).toContain("Version 1.");
      });
      await user.click(within(dialog).getByTestId("confirm-action"));

      await waitFor(() => {
        expect(harness.paramsOf("environment.secrets.destroy")).toEqual([
          {
            environmentId: ENV,
            secretId: SECRET_1_ID,
            versionId: VERSION_1_ID,
          },
        ]);
      });
    });

    it("sends no second capabilities read when a viewer is promoted and demoted again while the first is still held", async () => {
      const roleStore = createRoleStore();
      const gate = openGate();
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        roleStore,
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });

      setRole(roleStore, "editor");
      setRole(roleStore, "viewer");
      gate.resolve();

      expect(await screen.findByTestId("secrets-read-only")).toBeTruthy();
      await settled(harness);
      expect(capabilityReads(harness)).toBe(1);
    });

    it("sends one more capabilities read when a viewer is promoted while the first is still held, then draws the controls on write true", async () => {
      const roleStore = createRoleStore();
      const gate = openGate();
      const { harness, state } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        roleStore,
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });
      // The first read is out and waits on the gate; the next one is held.
      const second = holdCall(harness, CAPABILITIES_KEY, 0);

      setRole(roleStore, "editor");
      gate.resolve();

      // The refusal as it stands the moment the first answer is drawn.
      expect(await screen.findByTestId("secrets-read-only")).toBeTruthy();
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      await second.reached;
      expect(capabilityReads(harness)).toBe(2);

      state.capabilities = {
        environmentSecretsWrite: true,
        environmentSecretsEnabled: true,
        networkPolicy: { mode: "enforce", allow: [...EXAMPLE_NETWORK_ALLOW] },
      };
      second.release();

      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(
        within(rowOf("API_KEY")).getByTestId("secret-row-menu"),
      ).toBeTruthy();
      await settled(harness);
      expect(capabilityReads(harness)).toBe(2);
    });

    it("asks for capabilities with include=enabled", async () => {
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });
      await environmentRow("API_KEY");

      const asked = harness.cloudRequests.filter(
        (request) =>
          request.method === "GET" &&
          new URL(request.url).pathname.endsWith("/capabilities"),
      );
      expect(asked.length).toBeGreaterThan(0);
      for (const request of asked) {
        expect(new URL(request.url).searchParams.get("include")).toBe(
          "enabled",
        );
      }
    });
  });
});
