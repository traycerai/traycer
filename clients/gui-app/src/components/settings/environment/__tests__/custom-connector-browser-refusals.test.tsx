import {
  ADDRESS,
  BASE,
  checked,
  field,
  json,
  KEY,
  mountFormAuthn,
  NEW_ID,
  openForm,
  paste,
  press,
  SAVED_ID,
  type,
} from "./custom-connector-form-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import {
  mountConnectorReturns,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import {
  connectWithHeader,
  dialog,
  mountBrowserForm,
  untilWaiting,
  WAITS_FOR_SIGN_IN,
} from "./custom-connector-browser-test-support";
import { declaredServer } from "./mcp-skills-test-support";

describe("A browser login of the custom connector form that goes wrong", () => {
  it("keeps waiting, with Cancel again, when the server refuses the cancel", async () => {
    const { wire } = await mountBrowserForm({
      attempt: (_call, operation) =>
        operation === "cancel"
          ? wireRefusal(503, "broker_unavailable", null)
          : null,
    });
    await connectWithHeader();
    await untilWaiting();
    press("Cancel");
    await waitFor(() =>
      expect(wire.attemptCalls().map(({ operation }) => operation)).toContain(
        "cancel",
      ),
    );

    // The next read says the sign-in is still open.
    await waitFor(() => {
      act(() => refreshConnectorReturns());
      expect(
        dialog().getByRole("button", { name: "Cancel again" }),
      ).toBeTruthy();
    });
    expect(dialog().getByText("Couldn't cancel")).toBeTruthy();
    expect(screen.queryByText("Sign-in wasn’t finished")).toBeNull();
  });

  it("keeps the chosen login when the connector offers no browser login", async () => {
    const { fake } = await mountBrowserForm({
      prepare: () => wireRefusal(403, "oauth_not_enabled", null),
    });
    fake.check = () => checked({ signIn: "none" });
    await openForm();
    paste(ADDRESS);
    await dialog().findByText("No login needed");

    fireEvent.click(dialog().getByRole("radio", { name: "Browser login" }));
    press("Connect");

    await dialog().findByText("This connector doesn’t offer a browser login");
    expect(
      dialog().getByRole("radio", { name: "Browser login", checked: true }),
    ).toBeTruthy();
    expect(dialog().getByRole("radio", { name: "API key" })).toBeTruthy();
    expect(dialog().getByRole("radio", { name: "No login" })).toBeTruthy();
  });

  it("comes back filled with the reason when the sign-in is refused, with no key dialog over it", async () => {
    const { fake } = await mountBrowserForm({
      prepare: () => wireRefusal(409, "oauth_client_unconfigured", null),
    });
    await connectWithHeader();

    expect(
      await dialog().findByText("Acme has no browser login. Use an API key"),
    ).toBeTruthy();
    await waitFor(() => expect(fake.harness.queryClient.isFetching()).toBe(0));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      dialog().getByRole("heading", { name: "Add custom connector" }),
    ).toBeTruthy();
    expect(field("Name").value).toBe("Acme");
    expect(field("Header value").value).toBe("acme-team");
  });

  it.each([
    {
      signIn: "API key",
      key: KEY,
      sent: { signIn: "key", pat: KEY },
      ends: "refused",
      switchOn: () => json(409, { code: "name_taken" }),
      line: "Saved. Acme is off. Try turning it on again.",
    },
    {
      signIn: "No login",
      key: null,
      sent: { signIn: "none" },
      ends: "unanswered",
      switchOn: () => Promise.reject(new Error("The connection dropped.")),
      line: "Saved. Couldn't confirm whether Acme is on. Refresh and check.",
    },
  ])(
    "closes, and the page says why its row is off, when the connector it added is saved with $signIn and switching it on is $ends",
    async ({ signIn, key, sent, switchOn, line }) => {
      const { fake } = await mountBrowserForm({});
      fake.harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, switchOn);
      await connectWithHeader();
      await untilWaiting();
      press("Cancel");
      await screen.findByText("Sign-in wasn’t finished");
      fake.check = () => checked({ accepted: true });
      const { patch } = fake;
      fake.patch = (body, serverId) => {
        // It waits for no browser any more.
        fake.rows.delete(NEW_ID);
        return patch(body, serverId);
      };
      fireEvent.click(dialog().getByRole("radio", { name: signIn }));
      if (key !== null) type(field("API key"), key);
      press("Add");

      expect(await screen.findByText(line)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        await screen.findByRole("button", { name: /^Turn on/ }),
      ).toBeTruthy();
      expect(fake.saves()).toMatchObject([
        { method: "POST", path: `${BASE}/mcp-servers` },
        {
          method: "PATCH",
          path: `${BASE}/mcp-servers/${NEW_ID}`,
          body: sent,
        },
        { method: "PUT", path: `${BASE}/items/mcp_server` },
      ]);
    },
  );

  it("asks for the key, with the reason, when a row's own Connect is refused the same way", async () => {
    const fake = mountFormAuthn({
      servers: [
        declaredServer({
          serverId: SAVED_ID,
          name: "Acme",
          url: ADDRESS,
          item: null,
        }),
      ],
      secrets: [],
      host: {},
    });
    fake.rows.set(SAVED_ID, WAITS_FOR_SIGN_IN);
    await mountConnectorReturns(fake.harness, {
      prepare: () => wireRefusal(409, "oauth_client_unconfigured", null),
    });
    fake.render();
    await waitFor(() => expect(fake.harness.queryClient.isFetching()).toBe(0));
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));

    await screen.findByRole("dialog");
    expect(dialog().getByRole("heading", { name: "Add Acme" })).toBeTruthy();
    expect(
      dialog().getByText(/^Browser sign-in is unavailable for this connector/),
    ).toBeTruthy();
    expect(field("API key").value).toBe("");
  });
});
