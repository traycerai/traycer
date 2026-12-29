import {
  addressBox,
  ADDRESS,
  BASE,
  checked,
  connectorRow,
  field,
  held,
  json,
  KEY,
  mountFormAuthn,
  paste,
  press,
  pressRowMenu,
  SAVED_ID,
  type,
  type FormAuthn,
} from "./custom-connector-form-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import type { CustomConnectorSignInAnswer } from "@traycer/protocol/environment/custom-connector-requests";
import {
  SIGNED_IN,
  WAITS_FOR_SIGN_IN,
} from "./custom-connector-browser-test-support";
import { declaredServer } from "./mcp-skills-test-support";

const NAME = "Acme tools";
const ITEM = {
  key: NAME,
  revision: 4,
  toolToggles: { claude: { search: false } },
  offFor: ["codex" as const],
};
const WITH_KEY: CustomConnectorSignInAnswer = {
  signIn: "key",
  keyHeader: null,
  secret: {
    id: "880e8400-e29b-41d4-a716-446655440300",
    name: "Acme key",
    owned: true,
  },
  headerNames: ["X-Workspace"],
};

function dialog() {
  return within(screen.getByRole("dialog"));
}

function mountSaved(
  server: Partial<EnvironmentMcpServerDeclaration>,
  signIn: CustomConnectorSignInAnswer,
): FormAuthn {
  const fake = mountFormAuthn({
    servers: [
      declaredServer({
        serverId: SAVED_ID,
        name: NAME,
        url: ADDRESS,
        item: ITEM,
        ...server,
      }),
    ],
    secrets: [],
    host: {},
  });
  fake.signIn = () => json(200, signIn);
  return fake;
}

/** As in the app, where an answer outlives the dialog that asked for it. */
function keepsAnswers({ harness: { queryClient } }: FormAuthn): void {
  const { queries } = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({ queries: { ...queries, gcTime: 60_000 } });
}

/** The form of the saved connector, once it was read how it signs in. */
async function openEdit(): Promise<void> {
  await pressRowMenu(NAME, "Edit");
  await screen.findByRole("textbox", { name: "Name" });
}

function savedBody(fake: FormAuthn): unknown {
  expect(fake.saves().map(({ method, path }) => [method, path])).toEqual([
    ["PATCH", `${BASE}/mcp-servers/${SAVED_ID}`],
  ]);
  return fake.saves()[0]?.body;
}

describe("Editing a custom connector from its row", () => {
  it("blocks Save and Enter when a team header cannot reach this address", async () => {
    const plain = ADDRESS.replace(/^https:/u, "http:");
    const fake = mountSaved({ url: plain }, WITH_KEY);
    fake.render();
    await openEdit();

    const warning = dialog().getByText("Won’t work with this address");
    const save = dialog().getByRole("button", { name: "Save" });
    const warningId = warning.getAttribute("id");
    expect(warningId).not.toBeNull();
    expect(save.getAttribute("aria-describedby")?.split(/\s+/u)).toContain(
      warningId,
    );
    expect(
      save.matches(":disabled") ||
        save.getAttribute("aria-disabled") === "true",
    ).toBe(true);

    press("Save");
    fireEvent.keyDown(addressBox(), { key: "Enter" });
    expect(fake.saves()).toEqual([]);
    expect(fake.checks()).toEqual([]);
  });

  it("waits for the read, keeps the saved key and header out of a rename, and keeps the item's tools and providers", async () => {
    const fake = mountSaved({}, WITH_KEY);
    const read = held();
    fake.signIn = () => read.answer;
    fake.render();
    await pressRowMenu(NAME, "Edit");
    await screen.findByRole("dialog");
    expect(
      dialog().getByRole("heading", { name: `Edit ${NAME}` }),
    ).toBeTruthy();
    expect(dialog().queryByRole("button", { name: "Save" })).toBeNull();
    read.release(json(200, WITH_KEY));

    await screen.findByRole("textbox", { name: "Name" });
    expect(addressBox().value).toBe(ADDRESS);
    expect(dialog().getAllByText("Saved")).toHaveLength(2);
    type(field("Name"), "Acme work");
    press("Save");

    expect(await screen.findByText("Acme work saved")).toBeTruthy();
    expect(savedBody(fake)).toEqual({
      name: "Acme work",
      transport: "http",
      url: ADDRESS,
      command: null,
      args: [],
      env: [],
      toolToggles: ITEM.toolToggles,
      item: {
        key: "Acme-work",
        value: {
          mcpServerId: SAVED_ID,
          toolToggles: ITEM.toolToggles,
          offFor: ITEM.offFor,
        },
        revision: null,
        retire: { key: NAME, revision: ITEM.revision },
      },
    });
  });

  it("offers Retry when the read fails, and never shows an earlier opening's answer as current", async () => {
    const fake = mountSaved({}, WITH_KEY);
    keepsAnswers(fake);
    fake.signIn = () => json(500, {});
    fake.render();
    await pressRowMenu(NAME, "Edit");
    expect(
      await screen.findByText("Couldn't read this connector."),
    ).toBeTruthy();
    fake.signIn = () => json(200, WITH_KEY);
    press("Retry");
    await screen.findByRole("textbox", { name: "Name" });
    expect(dialog().getAllByText("Saved")).toHaveLength(2);
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const second = held();
    fake.signIn = () => second.answer;
    await pressRowMenu(NAME, "Edit");
    await screen.findByRole("dialog");
    expect(dialog().queryByText("Saved")).toBeNull();
    expect(dialog().queryByRole("button", { name: "Save" })).toBeNull();
    second.release(
      json(200, {
        signIn: "none",
        keyHeader: null,
        secret: null,
        headerNames: [],
      }),
    );
    await screen.findByRole("textbox", { name: "Name" });
    expect(dialog().queryByText("Saved")).toBeNull();
    expect(
      dialog()
        .getByRole("radio", { name: "No login" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("shows no earlier opening's answer when the read of this one fails", async () => {
    const fake = mountSaved({}, WITH_KEY);
    keepsAnswers(fake);
    fake.render();
    await openEdit();
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fake.signIn = () => json(500, {});
    await pressRowMenu(NAME, "Edit");
    expect(
      await screen.findByText("Couldn't read this connector."),
    ).toBeTruthy();
    expect(dialog().queryByText("Saved")).toBeNull();
    expect(dialog().queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("keeps an open form and what was typed when a later read fails", async () => {
    const fake = mountSaved({}, WITH_KEY);
    fake.render();
    await openEdit();
    type(field("Name"), "Acme work");
    let failed = 0;
    fake.signIn = () => {
      failed += 1;
      return json(500, {});
    };
    await act(() => fake.harness.queryClient.refetchQueries());

    expect(failed).toBe(1);
    expect(dialog().queryByText("Couldn't read this connector.")).toBeNull();
    expect(field("Name").value).toBe("Acme work");
    press("Save");
    expect(await screen.findByText("Acme work saved")).toBeTruthy();
  });

  it("takes a saved key back after Replace, and says when someone else changed the connector", async () => {
    const fake = mountSaved({}, { ...WITH_KEY, headerNames: [] });
    fake.render();
    await openEdit();
    press("Replace");
    expect(document.activeElement).toBe(field("API key"));
    type(field("API key"), KEY);
    press("Keep saved");
    expect(dialog().getByText("Saved")).toBeTruthy();
    expect(document.activeElement).toBe(
      dialog().getByRole("button", { name: "Replace" }),
    );
    fake.patch = () => json(409, { code: "revision_conflict" });
    press("Save");

    expect(
      await screen.findByText("This connector changed. Reopen it to edit."),
    ).toBeTruthy();
    expect(JSON.stringify(savedBody(fake))).not.toContain(KEY);
    expect(savedBody(fake)).not.toHaveProperty("pat");
  });

  it("asks for the key and the header's value again at another address", async () => {
    const fake = mountSaved({}, WITH_KEY);
    fake.render();
    await openEdit();
    paste("https://api.other.test/mcp");
    await waitFor(() => expect(fake.checks()).toHaveLength(1));
    await waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));
    expect(dialog().queryByText("Saved")).toBeNull();
    expect(field("API key").value).toBe("");
    expect(field("Header value").value).toBe("");
    press("Save");
    expect(dialog().getByText("Paste the key")).toBeTruthy();
    expect(dialog().getByText("Add a value")).toBeTruthy();
    expect(fake.saves()).toEqual([]);
  });

  it("leaves a connector that is switched off as it is when its address changes", async () => {
    const fake = mountSaved(
      { item: null },
      { signIn: "none", keyHeader: null, secret: null, headerNames: [] },
    );
    fake.check = () => checked({ signIn: "none" });
    fake.render();
    await openEdit();
    paste(`${ADDRESS}/v2`);
    await waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));
    press("Save");
    expect(await screen.findByText(`${NAME} saved`)).toBeTruthy();
    const body = savedBody(fake);
    expect(body).toMatchObject({ url: `${ADDRESS}/v2` });
    expect(body).not.toHaveProperty("item");
  });

  it("sends no item when a connector is switched to Browser login", async () => {
    const fake = mountSaved(
      {},
      { signIn: "none", keyHeader: null, secret: null, headerNames: [] },
    );
    fake.patch = (body) => {
      fake.servers.splice(
        0,
        1,
        ...fake.servers.map((server) => ({ ...server, item: null })),
      );
      fake.rows.set(SAVED_ID, { authType: "OAUTH", status: "DISCONNECTED" });
      return json(200, {
        server: connectorRow({ serverId: SAVED_ID, name: String(body.name) }),
      });
    };
    fake.render();
    await openEdit();
    fireEvent.click(dialog().getByRole("radio", { name: "Browser login" }));
    press("Save");

    expect(await screen.findByText(`${NAME} saved`)).toBeTruthy();
    const body = savedBody(fake);
    expect(body).toMatchObject({ signIn: "browser", name: NAME });
    expect(body).not.toHaveProperty("item");
    press("Done");
    const menu = await screen.findByRole("button", {
      name: `More for ${NAME}`,
    });
    const row = menu.closest("li");
    if (row === null) throw new Error("the connector has no row");
    expect(
      await within(row).findByRole("button", { name: /^Connect/ }),
    ).toBeTruthy();
  });

  describe("a connector that still waits for its browser login gets a key instead", () => {
    async function saveKey(
      switchOn: () =>
        | EnvironmentTransportAnswer
        | Promise<EnvironmentTransportAnswer>,
      name: string,
    ): Promise<FormAuthn> {
      const fake = mountSaved(
        { item: null },
        { signIn: "browser", keyHeader: null, secret: null, headerNames: [] },
      );
      fake.rows.set(SAVED_ID, WAITS_FOR_SIGN_IN);
      fake.check = () => checked({ accepted: true });
      fake.harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, switchOn);
      fake.render();
      await openEdit();
      type(field("Name"), name);
      fireEvent.click(dialog().getByRole("radio", { name: "API key" }));
      type(field("API key"), KEY);
      press("Save");
      return fake;
    }

    it("switches it on with one write and says it is saved", async () => {
      const fake = await saveKey(() => json(200, {}), NAME);

      expect(await screen.findByText(`${NAME} saved`)).toBeTruthy();
      expect(fake.saves()).toMatchObject([
        {
          method: "PATCH",
          path: `${BASE}/mcp-servers/${SAVED_ID}`,
          body: { signIn: "key", pat: KEY },
        },
        {
          method: "PUT",
          path: `${BASE}/items/mcp_server`,
          body: { value: { mcpServerId: SAVED_ID } },
        },
      ]);
    });

    it.each([
      {
        ends: "refused",
        switchOn: () => json(409, { code: "name_taken" }),
        line: "Saved. Acme work is off. Try turning it on again.",
      },
      {
        ends: "unanswered",
        switchOn: () => Promise.reject(new Error("The connection dropped.")),
        line: "Saved. Couldn't confirm whether Acme work is on. Refresh and check.",
      },
    ])(
      "closes, and the page says under the new name that it isn't known to be on: $ends",
      async ({ switchOn, line }) => {
        const fake = await saveKey(switchOn, "Acme work");

        expect(await screen.findByText(line)).toBeTruthy();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(fake.saves().map(({ method }) => method)).toEqual([
          "PATCH",
          "PUT",
        ]);
        expect(fake.saves()[0]?.body).toMatchObject({ name: "Acme work" });
      },
    );
  });

  it("asks to disconnect before a connected browser connector moves", async () => {
    const fake = mountSaved(
      {},
      { signIn: "browser", keyHeader: null, secret: null, headerNames: [] },
    );
    fake.rows.set(SAVED_ID, SIGNED_IN);
    fake.check = () => checked({ signIn: "browser" });
    fake.render();
    await openEdit();
    paste("https://api.other.test/mcp");
    await waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));
    press("Save");
    expect(
      dialog().getByText("Disconnect it before changing the address"),
    ).toBeTruthy();
    expect(addressBox().value).toBe("https://api.other.test/mcp");
    expect(fake.saves()).toEqual([]);
  });

  it("changes a header and keeps the saved key without trying it, which authn refuses", async () => {
    const fake = mountSaved({}, { ...WITH_KEY, headerNames: [] });
    fake.check = (body) =>
      "secretId" in body
        ? json(422, { code: "secret_not_bindable" })
        : checked({ accepted: true });
    fake.render();
    await openEdit();
    press("+ Add header");
    type(field("Header name"), "X-Team");
    type(field("Header value"), "acme");
    press("Save");

    expect(await screen.findByText(`${NAME} saved`)).toBeTruthy();
    expect(fake.checks()).toEqual([]);
    const body = savedBody(fake);
    expect(body).toMatchObject({
      signIn: "key",
      keyHeader: null,
      customHeaderChanges: { set: { "X-Team": "acme" }, remove: [] },
    });
    expect(body).not.toHaveProperty("pat");
    expect(body).not.toHaveProperty("patSecretId");
  });

  it("keeps a command that names an address a command, with every argument", async () => {
    const args = ["--url", "https://api.other.test/mcp", "--readonly"];
    const fake = mountSaved(
      { transport: "stdio", url: null, command: "my-mcp", args },
      { signIn: "none", keyHeader: null, secret: null, headerNames: [] },
    );
    fake.render();
    await openEdit();
    type(addressBox(), `${addressBox().value} --verbose-log`);
    press("Save");

    expect(await screen.findByText(`${NAME} saved`)).toBeTruthy();
    expect(savedBody(fake)).toMatchObject({
      transport: "stdio",
      url: null,
      command: "my-mcp",
      args: [...args, "--verbose-log"],
    });
    expect(fake.checks()).toEqual([]);
  });

  it("sends a command's arguments exactly as they were saved when only its name changed", async () => {
    const args = ["--label", " padded ", ""];
    const fake = mountSaved(
      { transport: "stdio", url: null, command: "acme-server", args },
      WITH_KEY,
    );
    fake.render();
    await openEdit();
    type(field("Name"), "Acme local");
    press("Save");
    expect(await screen.findByText("Acme local saved")).toBeTruthy();
    expect(savedBody(fake)).toMatchObject({
      transport: "stdio",
      url: null,
      command: "acme-server",
      args,
    });
  });
});

describe("A connector whose address holds a key in its host", () => {
  const address = `https://${KEY}.mcp.acme.example/mcp`;
  const moved = `https://${KEY}.mcp.acme.example/v2/mcp`;
  const NO_LOGIN: CustomConnectorSignInAnswer = {
    signIn: "none",
    keyHeader: null,
    secret: null,
    headerNames: [],
  };

  it("keeps the address when only the name is changed", async () => {
    const fake = mountSaved({ url: address }, NO_LOGIN);
    fake.render();
    await openEdit();
    expect(addressBox().value).not.toContain(KEY);
    type(field("Name"), "Acme work");
    press("Save");

    expect(await screen.findByText("Acme work saved")).toBeTruthy();
    expect(savedBody(fake)).toMatchObject({ url: address });
  });

  it("checks and saves the whole address after its path is changed", async () => {
    const fake = mountSaved({ url: address }, NO_LOGIN);
    fake.check = () => checked({ signIn: "none" });
    fake.render();
    await openEdit();
    const shown = addressBox().value;
    expect(shown).not.toContain(KEY);
    type(addressBox(), shown.replace("/mcp", "/v2/mcp"));
    // Save settles the typed address immediately and waits for its check.
    press("Save");

    expect(await screen.findByText(`${NAME} saved`)).toBeTruthy();
    expect(fake.checks()).toEqual([{ url: moved }]);
    expect(savedBody(fake)).toMatchObject({ url: moved });
  });
});
