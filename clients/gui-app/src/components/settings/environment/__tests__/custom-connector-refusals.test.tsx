import {
  addressBox,
  ADDRESS,
  BASE,
  checked,
  field,
  json,
  mountFormAuthn,
  openForm,
  paste,
  press,
  SAVED_ID,
  secret,
} from "./custom-connector-form-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { declaredServer } from "./mcp-skills-test-support";

const EMPTY = { servers: [], secrets: [], host: {} };

function dialog() {
  return within(screen.getByRole("dialog"));
}

async function pasteAndCheck(text: string): Promise<void> {
  paste(text);
  await waitFor(() => expect(field("Name").value).toBe("Acme"));
}

describe("A custom connector's refused save", () => {
  it("says a name the list already shows is taken, without asking authn to create", async () => {
    const fake = mountFormAuthn({
      ...EMPTY,
      servers: [declaredServer({ serverId: SAVED_ID, name: "Acme" })],
    });
    fake.check = () => checked({ signIn: "none" });
    fake.render();
    await screen.findByRole("button", { name: "More for Acme" });
    await openForm();
    await pasteAndCheck(ADDRESS);
    press("Add");
    expect(dialog().getByText("This name is taken")).toBeTruthy();
    expect(document.activeElement).toBe(field("Name"));
    expect(fake.saves()).toEqual([]);
  });

  it("says why for each refusal authn gives, and keeps the form filled", async () => {
    const fake = mountFormAuthn({
      ...EMPTY,
      secrets: [secret("acme-key", { name: "Acme key" })],
    });
    fake.render();
    await openForm();
    await pasteAndCheck(ADDRESS);
    fireEvent.click(
      dialog().getByRole("button", { name: "Use a saved secret" }),
    );
    const picker = await dialog().findByRole("combobox", {
      name: "Saved secret",
    });
    await waitFor(() => expect(picker).toHaveProperty("disabled", false));
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Acme key" }));
    fake.check = () => checked({ accepted: true });

    for (const refusal of [
      { status: 409, code: "name_taken", line: "This name is taken" },
      {
        status: 403,
        code: "environment_action_forbidden",
        line: "You can’t change connectors here any more",
      },
      {
        status: 400,
        code: "secret_destination_mismatch",
        line: "Acme key can’t be sent to this address",
      },
      {
        status: 500,
        code: "internal",
        line: "Couldn’t add this connector. Try again.",
      },
    ]) {
      fake.create = () => json(refusal.status, { code: refusal.code });
      press("Add");
      expect(await dialog().findByText(refusal.line)).toBeTruthy();
      expect(addressBox().value).toBe(ADDRESS);
      expect(field("Name").value).toBe("Acme");
    }
    expect(fake.saves()).toHaveLength(4);
    expect(
      fake.saves().every((sent) => sent.path === `${BASE}/mcp-servers`),
    ).toBe(true);
  });
});

// authn lists live secrets only, so a revoked one never reaches the picker.
describe("The saved secret picker", () => {
  it("offers only secrets that may be sent to the address, reads again after a failure, and sends the pick by id", async () => {
    let failing = false;
    const rows = [
      secret("usable", { name: "Usable key" }),
      secret("elsewhere", { destinations: ["other.test:443"] }),
      secret("another-connectors", { kind: "mcp_credential" }),
    ];
    const fake = mountFormAuthn({
      ...EMPTY,
      host: {
        "environment.secrets.list": () => {
          if (failing) throw new Error("host unavailable");
          return { secrets: rows, removed: [] };
        },
      },
    });
    fake.render();
    await screen.findByRole("button", { name: "Add custom" });
    failing = true;
    await openForm();
    await pasteAndCheck(ADDRESS);
    fireEvent.click(
      dialog().getByRole("button", { name: "Use a saved secret" }),
    );
    expect(
      await dialog().findByText("Couldn’t read your saved secrets"),
    ).toBeTruthy();

    failing = false;
    press("Try again");
    const picker = await dialog().findByRole("combobox", {
      name: "Saved secret",
    });
    await waitFor(() => expect(picker).toHaveProperty("disabled", false));
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    expect(
      (await screen.findAllByRole("option")).map((item) => item.textContent),
    ).toEqual(["Usable key"]);
    fireEvent.click(screen.getByRole("option", { name: "Usable key" }));
    fake.check = () => checked({ accepted: true });
    press("Add");

    expect(await screen.findByText("Acme connected")).toBeTruthy();
    expect(fake.checks().at(-1)).toEqual({
      url: ADDRESS,
      secretId: "usable",
      keyHeader: null,
    });
    expect(fake.saves()[0]?.body).toMatchObject({ patSecretId: "usable" });
    expect(fake.saves()[0]?.body).toMatchObject({ pat: null });
  });
});
