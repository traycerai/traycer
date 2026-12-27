import {
  addressBox,
  ADDRESS,
  checked,
  field,
  held,
  KEY,
  mountFormAuthn,
  openForm,
  paste,
  press,
  BASE,
  type,
  type FormAuthn,
} from "./custom-connector-form-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

const EMPTY = { servers: [], secrets: [], host: {} };

function dialog() {
  return within(screen.getByRole("dialog"));
}

function createdPaths(fake: FormAuthn): string[] {
  return fake.saves().map((sent) => `${sent.method} ${sent.path}`);
}

describe("Adding a custom connector", () => {
  it.each([
    {
      name: "QAJ685Missing",
      server: { command: "npx-qa-jira685-missing", args: [] },
      box: "npx-qa-jira685-missing",
    },
    {
      name: "QAJ685Shell",
      server: { command: "sh", args: ["-c", "exit 1"] },
      box: 'sh -c "exit 1"',
    },
    {
      name: "QAJ685Url",
      server: { url: "http://127.0.0.1:49513/mcp" },
      box: "http://127.0.0.1:49513/mcp",
    },
  ])(
    "reads a pasted mcpServers entry literally: $name",
    async ({ name, server, box }) => {
      const fake = mountFormAuthn(EMPTY);
      fake.render();
      await openForm();

      paste(JSON.stringify({ mcpServers: { [name]: server } }));

      await waitFor(() => expect(field("Name").value).toBe(name));
      expect(addressBox().value).toBe(box);
      expect(dialog().queryByText(/Found a key/iu)).toBeNull();
      expect(fake.checks()).toEqual([]);
      expect(fake.saves()).toEqual([]);
    },
  );

  it("keeps a malformed config masked and explains that it could not be read", async () => {
    const fake = mountFormAuthn(EMPTY);
    fake.render();
    await openForm();
    const malformed = `{"mcpServers":{"acme":{"url":"${ADDRESS}","headers":{"X-API-Key":"${KEY}"}}`;

    paste(malformed);

    expect(await screen.findByText("Couldn't read this config.")).toBeTruthy();
    expect(addressBox().value).not.toContain(KEY);
    expect(addressBox().value).toContain("••••");
    expect(dialog().queryByText(/Found a key/iu)).toBeNull();
    expect(fake.checks()).toEqual([]);
    expect(fake.saves()).toEqual([]);
  });

  it("blocks an impossible team sign-in on Add and Enter, and clears the block when the choice or header changes", async () => {
    const fake = mountFormAuthn(EMPTY);
    fake.check = () => checked({ signIn: "none" });
    fake.render();
    await openForm();
    paste(ADDRESS.replace(/^https:/u, "http:"));
    await waitFor(() => expect(fake.checks()).toHaveLength(1));
    await userEvent.click(dialog().getByRole("radio", { name: "No login" }));
    press("+ Add header");
    type(field("Header name"), "X-Workspace");
    type(field("Header value"), "acme");

    const warning = dialog().getByText("Won’t work with this address");
    const add = dialog().getByRole("button", { name: "Add" });
    const warningId = warning.getAttribute("id");
    expect(warningId).not.toBeNull();
    expect(add.getAttribute("aria-describedby")?.split(/\s+/u)).toContain(
      warningId,
    );
    expect(
      add.matches(":disabled") || add.getAttribute("aria-disabled") === "true",
    ).toBe(true);

    fireEvent.click(add);
    fireEvent.keyDown(addressBox(), { key: "Enter" });
    expect(fake.saves()).toEqual([]);
    expect(fake.checks()).toHaveLength(1);

    await userEvent.click(
      dialog().getByRole("radio", { name: "Browser login" }),
    );
    expect(dialog().queryByText("Won’t work with this address")).toBeNull();
    expect(
      add.matches(":disabled") || add.getAttribute("aria-disabled") === "true",
    ).toBe(false);

    await userEvent.click(dialog().getByRole("radio", { name: "No login" }));
    expect(dialog().getByText("Won’t work with this address")).toBeTruthy();
    await userEvent.click(
      dialog().getByRole("button", { name: "Remove header" }),
    );
    expect(dialog().queryByText("Won’t work with this address")).toBeNull();
    expect(
      add.matches(":disabled") || add.getAttribute("aria-disabled") === "true",
    ).toBe(false);
  });

  it.each([
    {
      name: "a sandbox-only sign-in",
      address: ADDRESS,
      signIn: "API key",
    },
    {
      name: "an unchecked local address",
      address: "http://127.0.0.1:4317/mcp",
      signIn: "No login",
    },
  ])("allows Add for $name", async ({ address, signIn }) => {
    const fake = mountFormAuthn(EMPTY);
    fake.check = () => checked({ signIn: "none", accepted: true, tools: 1 });
    fake.render();
    await openForm();
    paste(address);
    if (!address.startsWith("http://127.0.0.1"))
      await waitFor(() => expect(fake.checks()).toHaveLength(1));
    await userEvent.click(dialog().getByRole("radio", { name: signIn }));
    if (signIn === "API key") {
      type(field("API key"), KEY);
      expect(
        dialog().getByText("Works in sandboxes, not on computers"),
      ).toBeTruthy();
    } else {
      expect(dialog().getByText("Not checked yet")).toBeTruthy();
    }
    const add = dialog().getByRole("button", { name: "Add" });
    expect(
      add.matches(":disabled") || add.getAttribute("aria-disabled") === "true",
    ).toBe(false);
    press("Add");

    expect(await screen.findByText(/connected|added/iu)).toBeTruthy();
    if (address.startsWith("http://127.0.0.1"))
      expect(fake.checks()).toEqual([]);
    expect(fake.saves()).toHaveLength(1);
  });

  it("asks about a pasted address once, tries the key, creates it in one request and says the tool count", async () => {
    const fake = mountFormAuthn(EMPTY);
    fake.check = (body) =>
      checked("key" in body ? { accepted: true, tools: 12 } : {});
    fake.render();
    await openForm();

    paste(`${ADDRESS}\nAPI key: ${KEY}`);
    await waitFor(() => expect(field("Name").value).toBe("Acme"));
    expect(fake.checks()).toEqual([{ url: ADDRESS }]);
    expect(field("API key").value).toBe(KEY);
    press("Add");

    expect(await screen.findByText("Acme connected")).toBeTruthy();
    expect(screen.getByText("12 tools")).toBeTruthy();
    expect(createdPaths(fake)).toEqual([`POST ${BASE}/mcp-servers`]);
    expect(fake.checks()).toEqual([
      { url: ADDRESS },
      { url: ADDRESS, key: KEY, keyHeader: null },
    ]);
    expect(fake.writes().map((sent) => sent.path)).toEqual([
      `${BASE}/mcp-servers/check`,
      `${BASE}/mcp-servers/check`,
      `${BASE}/mcp-servers`,
    ]);
    expect(fake.saves()[0]?.body).toMatchObject({
      name: "Acme",
      url: ADDRESS,
      pat: KEY,
      item: { key: "Acme" },
    });
    press("Done");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the box, its cursor and what was typed meanwhile when the check answers, and drops an answer about an address that left", async () => {
    const fake = mountFormAuthn(EMPTY);
    const first = held();
    const second = held();
    const third = held();
    const answers = [first, second, third];
    let asked = 0;
    fake.check = () => answers[asked++]?.answer ?? checked({});
    fake.render();
    await openForm();

    paste(ADDRESS);
    await waitFor(() => expect(fake.checks()).toHaveLength(1));
    const box = addressBox();
    box.focus();
    type(box, `${ADDRESS}-typed-meanwhile`);
    first.release(checked({ signIn: "none" }));
    await waitFor(() => expect(field("Name").value).toBe("Acme"));
    expect(addressBox()).toBe(box);
    expect(box.value).toBe(`${ADDRESS}-typed-meanwhile`);
    expect(document.activeElement).toBe(box);

    paste("https://api.other.test/mcp");
    await waitFor(() => expect(fake.checks()).toHaveLength(2));
    paste("https://api.third.test/mcp");
    await waitFor(() => expect(fake.checks()).toHaveLength(3));
    third.release(checked({ name: "Third", signIn: "none" }));
    await waitFor(() => expect(field("Name").value).toBe("Third"));
    second.release(checked({ name: "Stale name", signIn: "key" }));
    await waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));
    expect(field("Name").value).toBe("Third");
    expect(addressBox()).toBe(box);
    expect(document.activeElement).toBe(box);
  });

  it("goes on by itself after an Add pressed during the check, unless the person typed in between", async () => {
    const fake = mountFormAuthn(EMPTY);
    const answers = [held(), held()];
    let asked = 0;
    fake.check = () => answers[asked++]?.answer ?? checked({});
    fake.render();
    await openForm();

    paste(ADDRESS);
    await waitFor(() => expect(fake.checks()).toHaveLength(1));
    press("Add");
    type(addressBox(), `${ADDRESS}/v2`);
    answers[0]?.release(checked({ signIn: "none" }));
    await waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));
    expect(fake.saves()).toEqual([]);

    paste(`${ADDRESS}/v3`);
    await waitFor(() => expect(fake.checks()).toHaveLength(2));
    press("Add");
    expect(fake.saves()).toEqual([]);
    answers[1]?.release(checked({ signIn: "none" }));
    expect(await screen.findByText("Acme connected")).toBeTruthy();
    expect(createdPaths(fake)[0]).toBe(`POST ${BASE}/mcp-servers`);
  });

  it("says the address and the name are required", async () => {
    const fake = mountFormAuthn(EMPTY);
    fake.render();
    await openForm();
    expect(addressBox().getAttribute("aria-required")).toBe("true");
    paste(ADDRESS);
    await waitFor(() => expect(field("Name").value).toBe("Acme"));
    expect(field("Name").getAttribute("aria-required")).toBe("true");
  });

  it("puts the cursor in the first field that is missing something and sends nothing", async () => {
    const fake = mountFormAuthn(EMPTY);
    fake.render();
    await openForm();

    press("Add");
    expect(dialog().getByText("Paste an address or a command")).toBeTruthy();
    expect(document.activeElement).toBe(addressBox());

    paste(ADDRESS);
    await waitFor(() => expect(field("Name").value).toBe("Acme"));
    type(field("Name"), "");
    press("Add");
    expect(dialog().getByText("Add a name")).toBeTruthy();
    expect(dialog().getByText("Paste the key")).toBeTruthy();
    expect(document.activeElement).toBe(field("Name"));

    type(field("Name"), "Acme");
    press("Add");
    expect(document.activeElement).toBe(field("API key"));
    expect(fake.saves()).toEqual([]);
    expect(fake.checks()).toEqual([{ url: ADDRESS }]);
  });

  it.each([
    {
      accepted: false,
      line: "The server refused this key",
      end: "Key refused",
    },
    {
      accepted: null,
      line: "Couldn’t test this key",
      end: "Not checked yet",
    },
  ])(
    "says '$line', and Add anyway saves without a second try",
    async ({ accepted, line, end }) => {
      const fake = mountFormAuthn(EMPTY);
      fake.check = () => checked({ accepted });
      fake.render();
      await openForm();
      paste(`${ADDRESS}\nAPI key: ${KEY}`);
      await waitFor(() => expect(field("Name").value).toBe("Acme"));
      press("Add");

      expect(await screen.findByText(line)).toBeTruthy();
      expect(document.activeElement).toBe(field("API key"));
      expect(fake.saves()).toEqual([]);
      expect(fake.checks()).toHaveLength(2);
      press("Add anyway");

      expect(await screen.findByText(end)).toBeTruthy();
      expect(fake.checks()).toHaveLength(2);
      expect(fake.saves()[0]?.body).toMatchObject({ pat: KEY });
    },
  );

  it("opens the next of two pasted servers in the same form, which cannot take the first one's name but keeps its own", async () => {
    const fake = mountFormAuthn(EMPTY);
    fake.check = () => checked({ signIn: "none" });
    fake.render();
    await openForm();
    paste("https://one.acme.test/mcp and https://docs.two.test/mcp");
    expect(await screen.findByText("2 servers found")).toBeTruthy();
    await waitFor(() => expect(field("Name").value).toBe("One"));
    type(field("Name"), "Shared");
    press("Add");

    fireEvent.click(
      await screen.findByRole("button", { name: /^Add .+ too$/ }),
    );
    await waitFor(() => expect(field("Name").value).not.toBe("Shared"));
    expect(addressBox().value).toBe("https://docs.two.test/mcp");
    expect(document.activeElement).toBe(addressBox());
    await waitFor(() => expect(fake.checks()).toHaveLength(2));
    type(field("Name"), "Shared");
    press("Add");
    expect(dialog().getByText("This name is taken")).toBeTruthy();
    expect(createdPaths(fake)).toHaveLength(1);

    type(field("Name"), "Two");
    press("Add");
    expect(await screen.findByText("Two connected")).toBeTruthy();
    expect(createdPaths(fake)).toEqual([
      `POST ${BASE}/mcp-servers`,
      `POST ${BASE}/mcp-servers`,
    ]);
    expect(fake.saves()[1]?.body).toMatchObject({
      name: "Two",
      url: "https://docs.two.test/mcp",
    });
  });
});

describe("Adding an address that holds a key in its host", () => {
  it("asks about the whole address, and shows none of the key", async () => {
    const address = `https://${KEY}.mcp.acme.example/mcp`;
    const fake = mountFormAuthn(EMPTY);
    fake.render();
    await openForm();
    paste(address);

    await waitFor(() => expect(fake.checks()).toEqual([{ url: address }]));
    expect(addressBox().value).not.toContain(KEY);
  });
});
