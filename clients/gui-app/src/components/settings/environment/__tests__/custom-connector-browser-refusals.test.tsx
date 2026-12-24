import {
  ADDRESS,
  BASE,
  checked,
  field,
  json,
  KEY,
  mountFormAuthn,
  NEW_ID,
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

  it("stays open when the connector it added gets a key but can't be switched on, and tries again on the next press", async () => {
    const { fake } = await mountBrowserForm({});
    let refused = true;
    fake.harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () =>
      refused ? json(409, { code: "name_taken" }) : json(200, {}),
    );
    await connectWithHeader();
    await untilWaiting();
    press("Cancel");
    await screen.findByText("Sign-in wasn’t finished");
    fake.check = () => checked({ accepted: true });
    fireEvent.click(dialog().getByRole("radio", { name: "API key" }));
    type(field("API key"), KEY);
    press("Add");

    expect(
      await dialog().findByText("Couldn’t add this connector. Try again."),
    ).toBeTruthy();
    expect(field("API key").value).toBe(KEY);

    refused = false;
    press("Add");
    expect(await screen.findByText("Acme connected")).toBeTruthy();
    const change = ["PATCH", `${BASE}/mcp-servers/${NEW_ID}`];
    const switchOn = ["PUT", `${BASE}/items/mcp_server`];
    expect(fake.saves().map(({ method, path }) => [method, path])).toEqual([
      ["POST", `${BASE}/mcp-servers`],
      change,
      switchOn,
      change,
      switchOn,
    ]);
  });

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
    fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));

    await screen.findByRole("dialog");
    expect(dialog().getByRole("heading", { name: "Add Acme" })).toBeTruthy();
    expect(
      dialog().getByText(/^Browser sign-in is unavailable for this connector/),
    ).toBeTruthy();
    expect(field("API key").value).toBe("");
  });
});
