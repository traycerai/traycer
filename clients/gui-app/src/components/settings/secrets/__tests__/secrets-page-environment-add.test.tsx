import {
  ENV_LABEL,
  SECRET_1_ID,
  VERSION_1_ID,
  TYPED_SECRET,
  CREATE_KEY,
  CLEAN_DELIVERY,
  FAILED_DELIVERY,
  asInput,
  makeSecret,
  mountSecretsPage,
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
import { describe, expect, it } from "vitest";
import {
  authnAnswer,
  personalPoolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { patternValues } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { SECRET_DELIVERY_FAILED_LINE } from "@/lib/sandboxes/secrets-page-copy";
import userEvent from "@testing-library/user-event";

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
