import {
  servingComputer,
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_EXTRA_ID,
  SECRET_NEW_ID,
  VERSION_2_ID,
  VERSION_NEW_ID,
  ADDED_AT,
  TYPED_SECRET,
  BASE_PATH,
  CREATE_KEY,
  accessPutKey,
  CLEAN_DELIVERY,
  type HarnessState,
  asInput,
  makeSecret,
  mountSecretsPage,
  accessReads,
  openGate,
  plainListReads,
  pollList,
  settled,
  typeNameAndValue,
  saveNewKey,
  editFirstPattern,
  saveLimits,
  rowOf,
  environmentRow,
  mountOne,
  DESTROYED_REMOVAL,
} from "./secrets-page-environment-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { sandboxSecretValueCreateRequestSchema } from "@traycer/protocol/host/sandbox-secrets-human-routes";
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
import { secretChangeRefusalLine } from "@/lib/sandboxes/secret-change-refusal-copy";
import { secretNameTakenByRowMessage } from "@/lib/sandboxes/secrets-page-copy";

describe("Secrets page where the environment takes keys by name", () => {
  describe("what the list that closes Add names", () => {
    const createWithoutListing = (
      harness: TeamPageHarness,
      state: HarnessState,
      secretIds: string[],
    ): void => {
      harness.cloudResponses.set(CREATE_KEY, (request) => {
        state.createBodies.push(
          sandboxSecretValueCreateRequestSchema.parse(request.body),
        );
        const secretId = secretIds.shift();
        if (secretId === undefined) throw new Error("No create answer left");
        return authnAnswer(201, { secretId, delivery: CLEAN_DELIVERY });
      });
    };

    it("draws nothing when the first list answer names the saved id only as a completed removal, and shows one row for a later key of that name", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      await screen.findByTestId("secrets-inline-add");
      await waitFor(() => {
        expect(accessReads(harness)).toBe(1);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      createWithoutListing(harness, state, [SECRET_NEW_ID, SECRET_EXTRA_ID]);
      const reads = plainListReads(harness);
      const listHold = openGate();
      state.plainListGate = listHold.promise;

      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "FRESH_KEY",
      );
      await waitFor(() => {
        expect(state.createBodies).toHaveLength(1);
      });
      state.removed = [
        {
          id: SECRET_NEW_ID,
          name: "FRESH_KEY",
          removal: {
            outcome: "destroyed",
            revokedAt: ADDED_AT,
            destroyedAt: ADDED_AT,
            targets: [],
          },
        },
      ];
      listHold.resolve();

      // The list that names the saved id only as removed has answered.
      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-removed-disclosure")).toBeNull();

      // A new key of the same name is the only row with that name.
      state.removed = [];
      state.plainListGate = null;
      await user.click(await screen.findByTestId("secrets-add"));
      state.secrets = [
        makeSecret({
          secretId: SECRET_EXTRA_ID,
          name: "FRESH_KEY",
          versionId: VERSION_NEW_ID,
        }),
      ];
      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "FRESH_KEY",
      );
      await environmentRow("FRESH_KEY");
      expect(
        screen
          .getAllByTestId("secret-environment-row")
          .filter(
            (entry) => entry.getAttribute("data-secret-name") === "FRESH_KEY",
          ),
      ).toHaveLength(1);
    });

    it("closes Add and draws nothing when the fresh read after the answer names the saved id neither live nor removed", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      await screen.findByTestId("secrets-inline-add");
      await waitFor(() => {
        expect(accessReads(harness)).toBe(1);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      createWithoutListing(harness, state, [SECRET_NEW_ID]);
      const reads = plainListReads(harness);

      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "GONE_KEY",
      );

      // The fresh read that names the saved id neither live nor removed.
      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-removed-disclosure")).toBeNull();
      expect(screen.queryByTestId("secret-row-delivery-failed")).toBeNull();
    });
  });

  describe("how a write's answer ends the form, then the list reads once", () => {
    async function typeReplacement(
      user: UserEvent,
      row: HTMLElement,
    ): Promise<HTMLElement> {
      await openRowMenuAction(user, row, "secret-row-replace");
      const form = await within(row).findByTestId("secret-row-replace-form");
      await user.type(
        asInput(within(form).getByTestId("secret-editor-value")),
        TYPED_SECRET,
      );
      return form;
    }

    /** Add offering Replace for API_KEY, pinned and with its value retained. */
    async function chooseReplaceFromAdd(user: UserEvent): Promise<HTMLElement> {
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await saveNewKey(user, editor, "API_KEY");
      await user.click(
        await within(editor).findByTestId("secret-editor-replace-instead"),
      );
      return editor;
    }

    it("closes a row's Replace on the accepted answer and reads the list once, while the host's read of the change is still held", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await settled(harness);
      const reads = plainListReads(harness);
      const hold = openGate();
      state.readNowGate = hold.promise;

      const form = await typeReplacement(user, row);
      await user.click(within(form).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(
          within(row).queryByTestId("secret-row-replace-panel"),
        ).toBeNull();
      });
      await waitFor(() => {
        expect(state.readNowReceived).toBe(1);
      });
      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });

      hold.resolve();
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("closes Add's Replace on the accepted answer and reads the list once, while the host's read of the change is still held", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne([]);
      await environmentRow("API_KEY");
      const editor = await chooseReplaceFromAdd(user);
      await settled(harness);
      const reads = plainListReads(harness);
      const received = state.readNowReceived;
      const hold = openGate();
      state.readNowGate = hold.promise;

      await user.click(within(editor).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      await waitFor(() => {
        expect(state.readNowReceived).toBe(received + 1);
      });
      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });

      hold.resolve();
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("shows why a Remove was refused and lets Cancel close the panel, while the host's read of the change is still held", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-remove");
      const confirm = await screen.findByTestId("secret-remove-confirm");
      await settled(harness);
      state.destroyRefused = true;
      const hold = openGate();
      state.readNowGate = hold.promise;

      await user.click(confirm);

      expect(
        (await screen.findByTestId("secret-remove-error")).textContent,
      ).toBe(secretChangeRefusalLine("destroy", "version_current"));
      const cancel = screen.getByTestId("secret-remove-cancel");
      await waitFor(() => {
        expect(cancel).toHaveProperty("disabled", false);
      });
      await user.click(cancel);
      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
      await waitFor(() => {
        expect(state.readNowReceived).toBe(1);
      });

      hold.resolve();
      await settled(harness);
      expect(state.readNowReceived).toBe(1);
    });

    /** What a write set going after it answered. */
    const followUps = (
      harness: TeamPageHarness,
      state: HarnessState,
    ): { lists: number; access: number; handovers: number } => ({
      lists: plainListReads(harness),
      access: accessReads(harness),
      handovers: state.readNowReceived,
    });

    it("keeps a row's Replace draft and starts no list read or handover when authn says the key was removed, then drops the row when the list does", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await settled(harness);
      const before = followUps(harness, state);
      state.secrets = [];

      const form = await typeReplacement(user, row);
      await user.click(within(form).getByTestId("secret-editor-submit"));

      expect(
        (await within(form).findByTestId("secret-editor-problem")).textContent,
      ).toBe("This key was removed.");
      await settled(harness);
      expect(
        asInput(within(form).getByTestId("secret-editor-value")).value,
      ).toBe(TYPED_SECRET);
      expect(state.replaceBodies).toHaveLength(1);
      expect(followUps(harness, state)).toEqual(before);

      await pollList(harness);
      await waitFor(() => {
        expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(
          0,
        );
      });
      expect(screen.queryByTestId("secret-row-replace-form")).toBeNull();
    });

    it("drops the row and its editor, and starts no follow-up, when the list drops the key before authn's refusal arrives", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await settled(harness);
      const held = holdCall(harness, `PATCH ${BASE_PATH}/${SECRET_1_ID}`, 0);
      const form = await typeReplacement(user, row);

      await user.click(within(form).getByTestId("secret-editor-submit"));
      await held.reached;
      state.secrets = [];
      await pollList(harness);
      await waitFor(() => {
        expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(
          0,
        );
      });
      const afterList = followUps(harness, state);
      held.release();
      await settled(harness);

      expect(state.replaceBodies).toHaveLength(1);
      expect(screen.queryByTestId("secret-row-replace-form")).toBeNull();
      expect(followUps(harness, state)).toEqual(afterList);
    });

    it.each([
      { when: "after the page has drawn the list's move", gap: false },
      { when: "in the gap before the page draws the list's move", gap: true },
    ])(
      "sends Add's Replace for a key the list moved to removed $when, keeps the draft, and starts no follow-up",
      async ({ gap }) => {
        const user = userEvent.setup();
        servingComputer.serves = true;
        const { harness, state } = mountOne([]);
        await environmentRow("API_KEY");
        const editor = await chooseReplaceFromAdd(user);
        const save = within(editor).getByTestId("secret-editor-submit");
        expect(save.textContent).toBe("Save");
        await settled(harness);

        state.secrets = [];
        state.removed = [
          { id: SECRET_1_ID, name: "API_KEY", removal: DESTROYED_REMOVAL },
        ];
        let afterList = followUps(harness, state);
        if (gap) {
          await holdingNotifications(async () => {
            await pollList(harness);
            act(() => {
              fireEvent.click(save);
            });
          });
          // The list refresh and the access read it starts, drawn after the press.
          afterList = {
            ...afterList,
            lists: afterList.lists + 1,
            access: afterList.access + 1,
          };
        } else {
          await pollList(harness);
          await waitFor(() => {
            expect(
              screen.queryAllByTestId("secret-environment-row"),
            ).toHaveLength(0);
          });
          afterList = followUps(harness, state);
          expect(
            within(editor).getByTestId("secret-editor-submit").textContent,
          ).toBe("Save");
          await user.click(within(editor).getByTestId("secret-editor-submit"));
        }

        expect(
          (await within(editor).findByTestId("secret-editor-problem"))
            .textContent,
        ).toBe("This key was removed.");
        await settled(harness);
        expect(state.replaceBodies).toHaveLength(1);
        expect(state.createBodies).toHaveLength(1);
        expect(
          asInput(within(editor).getByTestId("secret-editor-value")).value,
        ).toBe(TYPED_SECRET);
        expect(followUps(harness, state)).toEqual(afterList);
      },
    );

    it("keeps a limits editor's draft and starts no follow-up when authn says the key was removed, then drops the row when the list does", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      await settled(harness);
      const before = followUps(harness, state);
      state.secrets = [];
      await editFirstPattern(user, panel, "b.example");

      await user.click(within(panel).getByTestId("secret-access-save"));

      expect(
        (await screen.findByTestId("secret-access-error")).textContent,
      ).toBe("This key was removed.");
      await settled(harness);
      expect(patternValues(panel)).toEqual(["b.example"]);
      expect(followUps(harness, state)).toEqual(before);

      await pollList(harness);
      await waitFor(() => {
        expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(
          0,
        );
      });
      expect(screen.queryByTestId("secret-row-access-panel")).toBeNull();
    });

    it.each([
      {
        what: "a create answered name-taken",
        arrange: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(CREATE_KEY, () =>
            authnAnswer(409, {
              code: "secret_name_taken",
              message: "Taken.",
              accessMode: "fixed",
            }),
          );
        },
        open: () => Promise.resolve(),
        act: async (user: UserEvent) => {
          await user.click(await screen.findByTestId("secrets-add"));
          await saveNewKey(
            user,
            screen.getByTestId("secrets-inline-add"),
            "NEW_KEY",
          );
        },
      },
      {
        what: "a create refused",
        arrange: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(CREATE_KEY, () =>
            authnAnswer(400, { code: "invalid", error: "Refused." }),
          );
        },
        open: () => Promise.resolve(),
        act: async (user: UserEvent) => {
          await user.click(await screen.findByTestId("secrets-add"));
          await saveNewKey(
            user,
            screen.getByTestId("secrets-inline-add"),
            "NEW_KEY",
          );
        },
      },
      {
        what: "a Replace answered stale",
        arrange: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(`PATCH ${BASE_PATH}/${SECRET_1_ID}`, () =>
            authnAnswer(409, {
              code: "secret_version_stale",
              currentVersionId: VERSION_2_ID,
              changedBy: { kind: "dashboard" },
            }),
          );
        },
        open: () => Promise.resolve(),
        act: async (user: UserEvent) => {
          await openRowMenuAction(user, rowOf("API_KEY"), "secret-row-replace");
          const form = await within(rowOf("API_KEY")).findByTestId(
            "secret-row-replace-form",
          );
          await user.type(
            asInput(within(form).getByTestId("secret-editor-value")),
            TYPED_SECRET,
          );
          await user.click(within(form).getByTestId("secret-editor-submit"));
        },
      },
      {
        what: "a limits save refused",
        arrange: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(accessPutKey(SECRET_1_ID), () =>
            authnAnswer(400, { code: "invalid", error: "Refused." }),
          );
        },
        open: async (user: UserEvent) => {
          await openLimitsEditor(user, rowOf("API_KEY"));
        },
        act: async (user: UserEvent) => {
          const panel = screen.getByTestId("secret-row-access-panel");
          await editFirstPattern(user, panel, "b.example");
          await user.click(within(panel).getByTestId("secret-access-save"));
        },
      },
    ])(
      "starts no list read, access read or handover after $what",
      async ({ arrange, open, act: perform }) => {
        const user = userEvent.setup();
        servingComputer.serves = true;
        const { harness, state } = mountOne(["a.example"]);
        await environmentRow("API_KEY");
        await settled(harness);
        arrange(harness);
        await open(user);
        await settled(harness);
        const before = followUps(harness, state);

        await perform(user);
        await waitFor(() => {
          expect(
            screen.queryAllByRole("alert").length +
              screen.queryAllByTestId("secret-editor-problem").length,
          ).toBeGreaterThan(0);
        });
        await settled(harness);

        expect(followUps(harness, state)).toEqual(before);
      },
    );

    it("refreshes the access read after a limits 409 conflict", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      await settled(harness);
      const reads = accessReads(harness);
      state.nextStale = {
        code: "secret_access_stale",
        message: "Limits changed.",
        patterns: ["theirs.example"],
        accessRevision: 2,
      };
      await editFirstPattern(user, panel, "b.example");

      await user.click(within(panel).getByTestId("secret-access-save"));

      await waitFor(() => {
        expect(accessReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(accessReads(harness)).toBe(reads + 1);
    });

    it("reads the list once after a limits save settles", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      await settled(harness);
      const reads = plainListReads(harness);

      await saveLimits(user, row, "b.example");

      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("still writes an ordinary key's reach beside a managed GitHub key, and sends nothing for the GitHub key", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({ name: "API_KEY", patterns: ["a.example"] }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "GH_TOKEN",
            kind: "github",
            versionId: VERSION_2_ID,
          }),
        ],
      });
      const ordinary = await environmentRow("API_KEY");
      const github = await environmentRow("GH_TOKEN");

      await saveLimits(user, ordinary, "b.example");

      expect(state.putBodies).toEqual([
        {
          secretId: SECRET_1_ID,
          body: { accessRevision: 1, destinationPatterns: ["b.example"] },
        },
      ]);
      expect(within(github).queryByTestId("secret-row-menu")).toBeNull();
    });

    it("reads the list once after Remove settles", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-remove");
      const confirm = await screen.findByTestId("secret-remove-confirm");
      await waitFor(() => {
        expect(confirm.hasAttribute("disabled")).toBe(false);
      });
      await settled(harness);
      const reads = plainListReads(harness);

      await user.click(confirm);

      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("reads the list once after Retry cleanup settles", async () => {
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
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const retry = await within(row).findByTestId("removed-secret-retry");
      await settled(harness);
      const reads = plainListReads(harness);

      await user.click(retry);

      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("adds no list read when the versions answer of an open removed row is destroyed", async () => {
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
        setup: (held) => {
          held.versionsRemoval = DESTROYED_REMOVAL;
        },
      });
      const disclosure = await screen.findByTestId(
        "secrets-removed-disclosure",
      );
      await settled(harness);
      const reads = plainListReads(harness);

      await user.click(
        within(disclosure).getByTestId("secrets-removed-toggle"),
      );
      const row = await screen.findByTestId("removed-secret-row");

      await user.click(within(row).getByTestId("removed-secret-row-name"));

      await waitFor(() => {
        expect(screen.queryByTestId("removed-secret-row")).toBeNull();
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads);
    });
  });

  describe("Add's one current result", () => {
    async function openAddFor(user: UserEvent): Promise<HTMLElement> {
      await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      return screen.getByTestId("secrets-inline-add");
    }

    it("lets Save go for a name the cached list holds, and the server's answer offers Replace", async () => {
      const user = userEvent.setup();
      const { state } = mountOne([]);
      const editor = await openAddFor(user);

      await typeNameAndValue(user, editor, "API_KEY");
      const save = within(editor).getByTestId("secret-editor-submit");
      expect(save.hasAttribute("disabled")).toBe(false);
      await user.click(save);

      await within(editor).findByTestId("secret-editor-replace-instead");
      expect(state.createBodies).toHaveLength(1);
    });

    it.each([
      {
        next: "a refusal",
        status: 400,
        body: { code: "invalid", error: "Refused." },
        words: "Refused.",
      },
      {
        next: "a fixed-name answer",
        status: 409,
        body: {
          code: "secret_name_taken",
          message: "Taken.",
          accessMode: "fixed",
        },
        words: secretNameTakenByRowMessage("API_KEY"),
      },
    ])(
      "drops an unchosen offer when the next submission gets $next",
      async ({ status, body, words }) => {
        const user = userEvent.setup();
        const { harness } = mountOne([]);
        const editor = await openAddFor(user);
        await saveNewKey(user, editor, "API_KEY");
        await within(editor).findByTestId("secret-editor-replace-instead");
        harness.cloudResponses.set(CREATE_KEY, () => authnAnswer(status, body));

        await user.click(within(editor).getByTestId("secret-editor-submit"));

        await waitFor(() => {
          expect(
            within(editor).getByTestId("secret-editor-problem").textContent,
          ).toContain(words);
        });
        expect(
          within(editor).queryByTestId("secret-editor-replace-instead"),
        ).toBeNull();
      },
    );

    it("takes the unchosen offer away at the press, so Replace its value cannot be chosen while the request is pending", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne([]);
      const editor = await openAddFor(user);
      await saveNewKey(user, editor, "API_KEY");
      await within(editor).findByTestId("secret-editor-replace-instead");
      const held = holdCall(harness, CREATE_KEY, 0);

      await user.click(within(editor).getByTestId("secret-editor-submit"));
      await held.reached;

      expect(
        within(editor).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();
      held.release();
      await within(editor).findByTestId("secret-editor-replace-instead");
    });
  });
});
