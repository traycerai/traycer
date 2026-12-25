import {
  SECRET_1_ID,
  VERSION_1_ID,
  VERSION_2_ID,
  VERSION_REPLACED_ID,
  TYPED_SECRET,
  BASE_PATH,
  CREATE_KEY,
  replaceBodySchema,
  SECRET_2_ID,
  type HarnessState,
  asInput,
  makeSecret,
  toListRow,
  mountSecretsPage,
  openGate,
  plainListReads,
  pollList,
  settled,
  saveNewKey,
  rowOf,
} from "./secrets-page-environment-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { sandboxSecretValueCreateRequestSchema } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  authnAnswer,
  personalPoolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SECRET_DUPLICATE_NAME_MESSAGE } from "@/lib/sandboxes/secret-value-editor-model";
import {
  SECRET_REPLACE_ANYWAY_LABEL,
  SECRET_REPLACE_STALE,
  SECRET_REPLACE_UNCONFIRMED,
  secretCreateUnconfirmedMessage,
  secretNameTakenByRowMessage,
  secretNameTakenMessage,
} from "@/lib/sandboxes/secrets-page-copy";
import userEvent, { type UserEvent } from "@testing-library/user-event";

describe("Secrets page where the environment takes keys by name", () => {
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
});
