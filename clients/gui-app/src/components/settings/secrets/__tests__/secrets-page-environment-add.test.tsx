import {
  ENV_LABEL,
  SECRET_1_ID,
  VERSION_1_ID,
  VERSION_2_ID,
  VERSION_REPLACED_ID,
  TYPED_SECRET,
  BASE_PATH,
  CREATE_KEY,
  CLEAN_DELIVERY,
  FAILED_DELIVERY,
  replaceBodySchema,
  SECRET_2_ID,
  type HarnessState,
  asInput,
  makeSecret,
  toListRow,
  mountSecretsPage,
  accessReads,
  openGate,
  plainListReads,
  pollList,
  settled,
  typeNameAndValue,
  saveNewKey,
  expandedUsage,
  rowOf,
  environmentRow,
  mountOne,
  cachedText,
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
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { patternValues } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { SECRET_DUPLICATE_NAME_MESSAGE } from "@/lib/sandboxes/secret-value-editor-model";
import {
  SECRET_REPLACE_ANYWAY_LABEL,
  SECRET_REPLACE_STALE,
  SECRET_REPLACE_UNCONFIRMED,
  SECRET_DELIVERY_FAILED_LINE,
  secretCreateUnconfirmedMessage,
  secretNameTakenByRowMessage,
  secretNameTakenMessage,
} from "@/lib/sandboxes/secrets-page-copy";

describe("Secrets page where the environment takes keys by name", () => {
  describe("adding a key", () => {
    it("creates a key with no limit, and Limit domains opens its first pattern row and drops every drafted row on close", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });

      const editor = await screen.findByTestId("secrets-inline-add");
      expect(within(editor).queryByTestId("secret-editor-audience")).toBeNull();
      expect(
        within(editor).queryByTestId("secret-view-allowed-domains"),
      ).toBeNull();
      expect(
        within(editor).queryByTestId("secret-editor-environment-create"),
      ).toBeNull();
      const toggle = within(editor).getByTestId("secret-editor-limit-domains");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");

      await user.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(
        within(
          within(editor).getByTestId("secret-editor-environment-create"),
        ).getAllByTestId("secret-access-pattern-row"),
      ).toHaveLength(1);
      await user.type(
        asInput(within(editor).getByTestId("secret-access-pattern-input")),
        "drafted.example",
      );
      await user.click(within(editor).getByTestId("secret-access-add-pattern"));
      expect(
        within(editor).getAllByTestId("secret-access-pattern-row"),
      ).toHaveLength(2);

      await user.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(
        within(editor).queryByTestId("secret-editor-environment-create"),
      ).toBeNull();
      expect(
        within(editor).queryByTestId("secret-access-pattern-row"),
      ).toBeNull();
      await user.click(toggle);
      expect(
        patternValues(
          within(editor).getByTestId("secret-editor-environment-create"),
        ),
      ).toEqual([""]);
      await user.click(toggle);

      await saveNewKey(user, editor, "WEATHER_TOKEN");
      await screen.findByTestId("secret-environment-row");
      expect(state.createBodies).toEqual([
        {
          name: "WEATHER_TOKEN",
          value: TYPED_SECRET,
          destinationPatterns: [],
        },
      ]);
    });

    it("moves focus to the first pattern when the keyboard opens Limit domains, and back to the toggle that closes it", async () => {
      const user = userEvent.setup();
      mountSecretsPage({ source: personalPoolSource(), secrets: [] });

      const editor = await screen.findByTestId("secrets-inline-add");
      const toggle = within(editor).getByTestId("secret-editor-limit-domains");
      await user.click(within(editor).getByTestId("secret-editor-value"));
      await user.tab();
      await user.tab();
      expect(document.activeElement).toBe(toggle);
      await user.keyboard("{Enter}");
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      const first = within(editor).getByTestId("secret-access-pattern-input");
      expect(document.activeElement).toBe(first);

      await user.tab({ shift: true });
      expect(document.activeElement).toBe(toggle);
      await user.keyboard("{Enter}");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(
        within(editor).queryByTestId("secret-access-pattern-row"),
      ).toBeNull();
      expect(document.activeElement).toBe(toggle);
      expect(within(editor).getByTestId("secret-editor-limit-domains")).toBe(
        toggle,
      );
    });

    it("closes Add on the accepted create answer while the list read it starts is still held, and draws the key once it answers", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      await waitFor(() => {
        expect(accessReads(harness)).toBe(1);
      });
      await settled(harness);
      const reads = plainListReads(harness);
      const listHold = openGate();
      state.plainListGate = listHold.promise;

      await saveNewKey(user, editor, "WEATHER_TOKEN");

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      expect(state.createBodies).toHaveLength(1);
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);

      listHold.resolve();
      await environmentRow("WEATHER_TOKEN");
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it.each([
      {
        why: "a taken name",
        status: 409,
        body: {
          code: "secret_name_taken",
          message: "Taken.",
          accessMode: "fixed",
        },
      },
      {
        why: "a refusal",
        status: 400,
        body: { code: "invalid", error: "Refused." },
      },
    ])(
      "keeps the typed value when the create is refused for $why",
      async ({ status, body }) => {
        const user = userEvent.setup();
        const { harness } = mountSecretsPage({
          source: personalPoolSource(),
          secrets: [],
        });
        const editor = await screen.findByTestId("secrets-inline-add");
        harness.cloudResponses.set(CREATE_KEY, () => authnAnswer(status, body));

        await saveNewKey(user, editor, "REFUSED_KEY");
        await within(editor).findByTestId("secret-editor-problem");

        const value = asInput(
          within(editor).getByTestId("secret-editor-value"),
        );
        expect(value.value).toBe(TYPED_SECRET);
        expect(value.placeholder).toBe("Paste an API key or token");
      },
    );

    it("sends one create for two presses of Save in the same turn", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      await typeNameAndValue(user, editor, "TWICE_KEY");
      const submit = within(editor).getByTestId("secret-editor-submit");

      act(() => {
        fireEvent.click(submit);
        fireEvent.click(submit);
      });
      // Let the write settle, and Add close onto the list, before counting.
      await environmentRow("TWICE_KEY");
      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });

      expect(
        harness.cloudRequests.filter(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname.endsWith("/secrets/values"),
        ),
      ).toHaveLength(1);
    });

    it("draws no Clear and leaves Escape alone on an untouched empty-page form, and clears once anything is typed", async () => {
      const user = userEvent.setup();
      mountSecretsPage({ source: personalPoolSource(), secrets: [] });
      const editor = await screen.findByTestId("secrets-inline-add");
      const form = within(editor).getByTestId("secret-inline-editor");
      const name = asInput(within(editor).getByTestId("secret-editor-name"));

      expect(within(editor).queryByTestId("secret-editor-cancel")).toBeNull();
      // `fireEvent` answers false when the handler prevented the default.
      expect(fireEvent.keyDown(form, { key: "Escape" })).toBe(true);

      await user.type(name, "TMP_KEY");
      const clear = within(editor).getByTestId("secret-editor-cancel");
      expect(clear.textContent).toBe("Clear");
      await user.click(clear);
      expect(screen.getByTestId("secrets-inline-add")).toBeTruthy();
      expect(name.value).toBe("");
      expect(document.activeElement).toBe(name);
      expect(within(editor).queryByTestId("secret-editor-cancel")).toBeNull();

      await user.type(name, "TMP_KEY");
      expect(fireEvent.keyDown(form, { key: "Escape" })).toBe(false);
      expect(name.value).toBe("");
    });

    it("uses Cancel on a populated page and closes inline add", async () => {
      const user = userEvent.setup();
      mountOne([]);
      await user.click(await screen.findByTestId("secrets-add"));
      const populated = screen.getByTestId("secrets-inline-add");
      expect(
        within(populated).getByTestId("secret-editor-cancel").textContent,
      ).toBe("Cancel");
      await user.click(within(populated).getByTestId("secret-editor-cancel"));
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByTestId("secrets-add"));
      });
    });

    it("flags an invalid domain on its own row only, syncs include-subdomains and shows the limit on the row", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });

      const editor = await screen.findByTestId("secrets-inline-add");
      await user.click(
        within(editor).getByTestId("secret-editor-limit-domains"),
      );
      const input = asInput(
        within(editor).getByTestId("secret-access-pattern-input"),
      );
      const includeSubdomains = within(editor).getByTestId(
        "secret-access-include-subdomains",
      );
      await user.type(input, "not a domain");
      expect(
        within(editor).getByTestId("secret-access-pattern-problem"),
      ).toBeTruthy();
      expect(
        within(editor).queryByTestId("secret-access-pattern-preview"),
      ).toBeNull();
      await user.clear(input);
      await user.type(input, "api.example.com");
      expect(
        within(editor).queryByTestId("secret-access-pattern-problem"),
      ).toBeNull();
      await user.click(includeSubdomains);
      expect(input.value).toBe("*.api.example.com");

      await saveNewKey(user, editor, "LIMITED_KEY");
      const row = await screen.findByTestId("secret-environment-row");
      expect(state.createBodies[0]?.destinationPatterns).toEqual([
        "*.api.example.com",
      ]);
      expect((await expandedUsage(user, row)).textContent).toBe(
        `All sandboxes in ${ENV_LABEL} · Only api.example.com and its subdomains`,
      );
    });

    it("marks a create that could not be handed to some running sandboxes on the key's row, and clears it once Retry is handed to every one", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      state.delivery = FAILED_DELIVERY;

      const editor = await screen.findByTestId("secrets-inline-add");
      await saveNewKey(user, editor, "PARTIAL_KEY");
      const row = await environmentRow("PARTIAL_KEY");
      expect(
        (await within(row).findByTestId("secret-row-delivery-failed"))
          .textContent,
      ).toContain(SECRET_DELIVERY_FAILED_LINE);

      state.delivery = CLEAN_DELIVERY;
      const retry = within(row).getByRole("button", {
        name: "Retry PARTIAL_KEY",
      });
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      await user.click(retry);

      await waitFor(() => {
        expect(within(row).queryByTestId("secret-row-status")).toBeNull();
      });
      expect(
        within(row).queryByTestId("secret-row-delivery-failed"),
      ).toBeNull();
    });
  });

  describe("how a refused create is shown", () => {
    async function submitCreate(
      user: UserEvent,
      name: string,
    ): Promise<HTMLElement> {
      const editor = await screen.findByTestId("secrets-inline-add");
      await saveNewKey(user, editor, name);
      return editor;
    }

    it("offers Replace for a taken environment key, pinned to the version the answer named", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      harness.cloudResponses.set(CREATE_KEY, (request) => {
        state.createBodies.push(
          sandboxSecretValueCreateRequestSchema.parse(request.body),
        );
        // The list publishes the key at v2; the answer names v1.
        state.secrets = [
          makeSecret({ name: "WEATHER_TOKEN", versionId: VERSION_2_ID }),
        ];
        return authnAnswer(409, {
          code: "secret_name_taken",
          message: "WEATHER_TOKEN is already in use.",
          accessMode: "environment",
          secretId: SECRET_1_ID,
          versionId: VERSION_1_ID,
        });
      });
      await saveNewKey(user, editor, "WEATHER_TOKEN");

      expect(
        (await within(editor).findByTestId("secret-editor-problem"))
          .textContent,
      ).toContain(SECRET_DUPLICATE_NAME_MESSAGE);
      await user.click(
        within(editor).getByTestId("secret-editor-replace-instead"),
      );
      await user.click(within(editor).getByTestId("secret-editor-submit"));

      // The retained value, pinned to v1: the current v2 refuses it.
      await waitFor(() => {
        expect(
          within(editor).getByTestId("secret-editor-problem").textContent,
        ).toContain(SECRET_REPLACE_STALE);
      });
      await user.click(within(editor).getByTestId("secret-editor-submit"));
      await waitFor(() => {
        expect(state.replaceBodies).toHaveLength(2);
      });
      expect(state.createBodies).toHaveLength(1);
      // After the stale answer the form takes the version the list shows.
      expect(state.replaceBodies).toEqual([
        {
          secretId: SECRET_1_ID,
          body: { expectedVersionId: VERSION_1_ID, value: TYPED_SECRET },
        },
        {
          secretId: SECRET_1_ID,
          body: { expectedVersionId: VERSION_2_ID, value: TYPED_SECRET },
        },
      ]);

      // A replace accepted from Add is said on the key's own row.
      await waitFor(() => {
        expect(
          within(rowOf("WEATHER_TOKEN")).getByTestId("secret-row-status")
            .textContent,
        ).toContain("Replaced");
      });
      await user.click(
        within(rowOf("WEATHER_TOKEN")).getByTestId("secret-row-name"),
      );
      expect(
        await within(rowOf("WEATHER_TOKEN")).findByTestId(
          "secret-rotation-status",
        ),
      ).toBeTruthy();
    });

    const clickSave = async (user: UserEvent, editor: HTMLElement) => {
      await user.click(within(editor).getByTestId("secret-editor-submit"));
    };

    /** Add's taken name turned into Replace, pinned to v1 while the list shows v2; the first Replace answers `first`. */
    async function openAddReplaceAnsweredBy(
      first: "stale" | "unconfirmed",
      submit: (user: UserEvent, editor: HTMLElement) => Promise<void>,
    ) {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      harness.cloudResponses.set(CREATE_KEY, (request) => {
        state.createBodies.push(
          sandboxSecretValueCreateRequestSchema.parse(request.body),
        );
        state.secrets = [
          makeSecret({ name: "WEATHER_TOKEN", versionId: VERSION_2_ID }),
        ];
        return authnAnswer(409, {
          code: "secret_name_taken",
          message: "WEATHER_TOKEN is already in use.",
          accessMode: "environment",
          secretId: SECRET_1_ID,
          versionId: VERSION_1_ID,
        });
      });
      let replaces = 0;
      harness.cloudResponses.set(
        `PATCH ${BASE_PATH}/${SECRET_1_ID}`,
        (request) => {
          state.replaceBodies.push({
            secretId: SECRET_1_ID,
            body: replaceBodySchema.parse(request.body),
          });
          replaces += 1;
          if (replaces > 1) {
            return authnAnswer(200, {
              secret: toListRow(
                makeSecret({
                  name: "WEATHER_TOKEN",
                  versionId: VERSION_REPLACED_ID,
                }),
                false,
              ),
              rotation: {
                rotationId: "50000000-0000-4000-8000-000000000001",
                versionId: VERSION_REPLACED_ID,
              },
            });
          }
          if (first === "unconfirmed") {
            throw new Error("simulated transport failure");
          }
          return authnAnswer(409, {
            code: "secret_version_stale",
            currentVersionId: VERSION_REPLACED_ID,
            changedBy: { kind: "dashboard" },
          });
        },
      );
      await saveNewKey(user, editor, "WEATHER_TOKEN");
      await user.click(
        await within(editor).findByTestId("secret-editor-replace-instead"),
      );
      await submit(user, editor);
      await waitFor(() => {
        expect(
          within(editor).getByTestId("secret-editor-problem"),
        ).toBeTruthy();
      });
      await settled(harness);
      return { user, state, editor };
    }

    it("keeps the typed value and sends nothing after a stale Replace from Add until Save reads Replace anyway", async () => {
      const { user, state, editor } = await openAddReplaceAnsweredBy(
        "stale",
        clickSave,
      );

      expect(
        within(editor).getByTestId("secret-editor-problem").textContent,
      ).toContain(SECRET_REPLACE_STALE);
      expect(
        within(editor).getByTestId("secret-editor-submit").textContent,
      ).toBe(SECRET_REPLACE_ANYWAY_LABEL);
      expect(
        asInput(within(editor).getByTestId("secret-editor-value")).value,
      ).toBe(TYPED_SECRET);
      expect(state.replaceBodies).toHaveLength(1);

      await user.click(within(editor).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(state.replaceBodies).toHaveLength(2);
      });
      expect(
        state.replaceBodies.map((entry) => entry.body.expectedVersionId),
      ).toEqual([VERSION_1_ID, VERSION_REPLACED_ID]);
    });

    it.each([
      {
        where: "Save",
        valueFieldMustUseButton: false,
        focus: (editor: HTMLElement) =>
          within(editor).getByTestId("secret-editor-submit"),
      },
      {
        where: "the Value field",
        valueFieldMustUseButton: true,
        focus: (editor: HTMLElement) =>
          within(editor).getByTestId("secret-editor-value"),
      },
    ])(
      "sends one Replace from Add when Enter is held on $where over a stale answer and requires activation of Replace anyway for the newer version",
      async ({ focus, valueFieldMustUseButton }) => {
        const { user, state, editor } = await openAddReplaceAnsweredBy(
          "stale",
          async (typist, form) => {
            act(() => {
              focus(form).focus();
            });
            await typist.keyboard("{Enter>}");
          },
        );

        const submit = await waitFor(() => {
          const button = within(editor).getByRole("button", {
            name: SECRET_REPLACE_ANYWAY_LABEL,
          });
          expect(button).toHaveProperty("disabled", false);
          return button;
        });
        const target = focus(editor);
        act(() => {
          target.focus();
        });
        expect(
          fireEvent.keyDown(target, {
            key: "Enter",
            code: "Enter",
            repeat: true,
          }),
        ).toBe(false);
        await user.keyboard("{/Enter}");
        expect(state.replaceBodies).toHaveLength(1);
        if (valueFieldMustUseButton) {
          await user.keyboard("{Enter}");
          expect(submit).toHaveProperty("disabled", false);
          expect(state.replaceBodies).toHaveLength(1);
          act(() => {
            submit.focus();
          });
        }
        await user.keyboard("{Enter}");
        await waitFor(() => {
          expect(state.replaceBodies).toHaveLength(2);
        });
        expect(state.replaceBodies[1].body.expectedVersionId).toBe(
          VERSION_REPLACED_ID,
        );
      },
    );

    it("keeps Save's label and the original version after an unconfirmed Replace from Add", async () => {
      const { user, state, editor } = await openAddReplaceAnsweredBy(
        "unconfirmed",
        clickSave,
      );

      expect(
        within(editor).getByTestId("secret-editor-problem").textContent,
      ).toContain(SECRET_REPLACE_UNCONFIRMED);
      expect(
        within(editor).getByTestId("secret-editor-submit").textContent,
      ).toBe("Save");

      await user.click(within(editor).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(state.replaceBodies).toHaveLength(2);
      });
      expect(
        state.replaceBodies.map((entry) => entry.body.expectedVersionId),
      ).toEqual([VERSION_1_ID, VERSION_1_ID]);
    });

    it.each([
      { accessMode: "environment", name: "GH_TOKEN" },
      { accessMode: "fixed", name: "GH_TOKEN" },
      { accessMode: "environment", name: "MY_GITHUB_KEY" },
    ] as const)(
      "never offers Replace for a taken managed GitHub key ($name in $accessMode mode)",
      async ({ accessMode, name }) => {
        const user = userEvent.setup();
        const { state } = mountSecretsPage({
          source: personalPoolSource(),
          secrets: [makeSecret({ name, kind: "github", accessMode })],
        });
        await waitFor(() => {
          expect(rowOf(name).getAttribute("data-secret-mode")).toBe(accessMode);
        });
        await user.click(await screen.findByTestId("secrets-add"));
        const editor = await submitCreate(user, name);
        expect(
          (await within(editor).findByTestId("secret-editor-problem"))
            .textContent,
        ).toContain(secretNameTakenMessage(name));
        expect(
          within(editor).queryByTestId("secret-editor-replace-instead"),
        ).toBeNull();
        expect(state.createBodies).toHaveLength(1);
        expect(state.replaceBodies).toEqual([]);
      },
    );

    it("lets the server accept GH_TOKEN after Disconnect while the list still shows the managed key", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({ name: "GH_TOKEN", kind: "github", accessMode: "fixed" }),
        ],
      });
      await user.click(await screen.findByTestId("secrets-add"));
      expect(rowOf("GH_TOKEN")).toBeTruthy();
      state.secrets = [];
      await submitCreate(user, "GH_TOKEN");
      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      expect(state.createBodies).toHaveLength(1);
      expect(state.replaceBodies).toEqual([]);
    });

    /**
     * Add over a list that has not yet shown `name`: the create answers
     * "taken" for the environment key SECRET_1_ID at VERSION_1_ID. `afterAnswer`
     * sets what the list read that follows the conflict returns, and that read
     * is held until the test has looked at the form.
     */
    async function takenOverStaleList(
      name: string,
      afterAnswer: (state: HarnessState) => void,
    ) {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      const gate = openGate();
      harness.cloudResponses.set(CREATE_KEY, (request) => {
        state.createBodies.push(
          sandboxSecretValueCreateRequestSchema.parse(request.body),
        );
        afterAnswer(state);
        state.plainListGate = gate.promise;
        return authnAnswer(409, {
          code: "secret_name_taken",
          message: `${name} is already in use.`,
          accessMode: "environment",
          secretId: SECRET_1_ID,
          versionId: VERSION_1_ID,
        });
      });
      const reads = plainListReads(harness);
      await saveNewKey(user, editor, name);
      await waitFor(() => {
        expect(plainListReads(harness)).toBeGreaterThan(reads);
      });
      // Nothing is offered on the answer alone, while the fresh read is out.
      expect(
        within(editor).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();
      gate.resolve();
      await settled(harness);
      await within(editor).findByTestId("secret-editor-problem");
      return { user, state, editor };
    }

    it.each([
      {
        why: "the fresh list shows it as the managed GitHub key",
        line: secretNameTakenMessage("GH_TOKEN"),
        afterAnswer: (state: HarnessState) => {
          state.secrets = [makeSecret({ name: "GH_TOKEN", kind: "github" })];
        },
      },
      {
        why: "the fresh list does not show it",
        line: secretNameTakenMessage("GH_TOKEN"),
        afterAnswer: (state: HarnessState) => {
          state.secrets = [];
        },
      },
      {
        why: "the fresh list shows another key under that name",
        line: secretNameTakenByRowMessage("GH_TOKEN"),
        afterAnswer: (state: HarnessState) => {
          state.secrets = [
            makeSecret({ name: "GH_TOKEN", secretId: SECRET_2_ID }),
          ];
        },
      },
      {
        why: "the fresh list read fails",
        line: secretNameTakenMessage("GH_TOKEN"),
        afterAnswer: (state: HarnessState) => {
          state.plainListFailing = true;
        },
      },
    ])(
      "never offers Replace for a taken GH_TOKEN over a stale list when $why",
      async ({ afterAnswer, line }) => {
        const { state, editor } = await takenOverStaleList(
          "GH_TOKEN",
          afterAnswer,
        );

        expect(
          within(editor).queryByTestId("secret-editor-replace-instead"),
        ).toBeNull();
        expect(
          within(editor).getByTestId("secret-editor-problem").textContent,
        ).toContain(line);
        expect(state.createBodies).toHaveLength(1);
        expect(state.replaceBodies).toEqual([]);
      },
    );

    it("offers Replace for a taken GH_TOKEN once a fresh list shows the same key, pinned to the answer's version", async () => {
      const { user, state, editor } = await takenOverStaleList(
        "GH_TOKEN",
        (harnessState) => {
          harnessState.secrets = [
            makeSecret({ name: "GH_TOKEN", versionId: VERSION_2_ID }),
          ];
        },
      );

      expect(
        within(editor).getByTestId("secret-editor-problem").textContent,
      ).toContain(SECRET_DUPLICATE_NAME_MESSAGE);
      await user.click(
        within(editor).getByTestId("secret-editor-replace-instead"),
      );
      await user.click(within(editor).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(state.replaceBodies).toHaveLength(1);
      });
      expect(state.replaceBodies[0]).toEqual({
        secretId: SECRET_1_ID,
        body: { expectedVersionId: VERSION_1_ID, value: TYPED_SECRET },
      });
    });

    it("says to use the row only while a row of that name is listed, and the generic taken-name line once the list drops it", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "FIXED_KEY", accessMode: "fixed" })],
      });
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = await submitCreate(user, "FIXED_KEY");
      const problem = (): string =>
        within(editor).getByTestId("secret-editor-problem").textContent;
      await waitFor(() => {
        expect(problem()).toContain(secretNameTakenByRowMessage("FIXED_KEY"));
      });
      expect(
        within(editor).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();

      state.secrets = [];
      await pollList(harness);

      await waitFor(() => {
        expect(problem()).toContain(secretNameTakenMessage("FIXED_KEY"));
      });
      expect(problem()).not.toContain(secretNameTakenByRowMessage("FIXED_KEY"));
    });

    it("asks for another name when the key is one this page does not list", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      state.hiddenNames = ["OTHER_KEY"];
      const editor = await submitCreate(user, "OTHER_KEY");

      expect(
        (await within(editor).findByTestId("secret-editor-problem"))
          .textContent,
      ).toContain(secretNameTakenMessage("OTHER_KEY"));
      expect(
        within(editor).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();
    });

    it("says it could not confirm the save when the create's answer is lost", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      harness.cloudResponses.set(CREATE_KEY, () => {
        throw new Error("simulated transport failure");
      });
      const editor = await submitCreate(user, "LOST_KEY");

      expect(
        (await within(editor).findByTestId("secret-editor-problem"))
          .textContent,
      ).toContain(secretCreateUnconfirmedMessage("LOST_KEY"));
    });
  });

  it("leaves no typed value in the input or in any cache once a save settles", async () => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "EXISTING_KEY" })],
    });
    await user.click(await screen.findByTestId("secrets-add"));
    const editor = screen.getByTestId("secrets-inline-add");
    await saveNewKey(user, editor, "FRESH_KEY");
    await environmentRow("FRESH_KEY");

    expect(cachedText(harness)).not.toContain(TYPED_SECRET);
    await user.click(await screen.findByTestId("secrets-add"));
    expect(
      asInput(
        within(screen.getByTestId("secrets-inline-add")).getByTestId(
          "secret-editor-value",
        ),
      ).value,
    ).toBe("");
  });

  describe("an add form opened on an empty list", () => {
    it("stays mounted with its draft, and offers Replace, when the create finds the key and the list gains its row", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      harness.cloudResponses.set(CREATE_KEY, () => {
        state.secrets = [makeSecret({ name: "TAKEN_KEY" })];
        return authnAnswer(409, {
          code: "secret_name_taken",
          message: "TAKEN_KEY is already in use.",
          accessMode: "environment",
          secretId: SECRET_1_ID,
          versionId: VERSION_1_ID,
        });
      });

      await saveNewKey(user, editor, "TAKEN_KEY");
      await within(editor).findByTestId("secret-editor-replace-instead");
      await pollList(harness);
      await waitFor(() => {
        expect(rowOf("TAKEN_KEY")).toBeTruthy();
      });

      const kept = screen.getByTestId("secrets-inline-add");
      expect(
        asInput(within(kept).getByTestId("secret-editor-name")).value,
      ).toBe("TAKEN_KEY");
      expect(
        within(kept).getByTestId("secret-editor-replace-instead"),
      ).toBeTruthy();
    });

    it("keeps the form and its unsent draft when another editor adds the first key", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      await user.type(
        asInput(within(editor).getByTestId("secret-editor-name")),
        "DRAFT_KEY",
      );

      state.secrets = [makeSecret({ name: "THEIR_KEY" })];
      await pollList(harness);
      await waitFor(() => {
        expect(rowOf("THEIR_KEY")).toBeTruthy();
      });

      const kept = screen.getByTestId("secrets-inline-add");
      expect(
        asInput(within(kept).getByTestId("secret-editor-name")).value,
      ).toBe("DRAFT_KEY");
    });
  });
});
