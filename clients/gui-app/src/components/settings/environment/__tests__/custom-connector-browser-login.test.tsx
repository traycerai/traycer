import {
  BASE,
  field,
  held,
  NEW_ID,
  press,
  type,
} from "./custom-connector-form-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished } from "vitest";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { setWebApp } from "@/lib/mobile-app";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  wireEnvelope,
  type WireCall,
} from "./connector-return-runtime-test-support";
import {
  connectedEnvelope,
  connectWithHeader,
  dialog,
  enterReturnCode,
  mountBrowserForm,
  signsIn,
  untilWaiting,
  WAITING,
} from "./custom-connector-browser-test-support";

describe("Browser login from the custom connector form", () => {
  it("creates with oauth and the headers, writes no item, signs in for the new connector and says connected", async () => {
    const signIn = { done: false };
    const { fake, wire, runtime } = await mountBrowserForm({
      attempt: (call, operation) =>
        operation === "status" && signIn.done ? connectedEnvelope(call) : null,
    });
    await connectWithHeader();

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(await dialog().findByText(WAITING)).toBeTruthy();
    expect(fake.saves()).toHaveLength(1);
    expect(fake.saves()[0]).toMatchObject({
      method: "POST",
      path: `${BASE}/mcp-servers`,
      body: { oauth: true, customHeaders: { "X-Workspace": "acme-team" } },
    });
    expect(wire.prepares()[0]?.body).toMatchObject({
      selection: { serverId: NEW_ID },
    });

    signIn.done = true;
    signsIn(fake);
    act(() => refreshConnectorReturns());

    expect(await screen.findByText("Acme connected")).toBeTruthy();
    expect(fake.saves()).toHaveLength(1);
  });

  it("takes the return code inside the form, and a right one ends connected", async () => {
    const test = await mountBrowserForm({
      attempt: (call, operation) => {
        if (operation === "preview")
          return wireEnvelope(
            call,
            { kind: "preview", workspaceLabel: null },
            WIRE_PHASE_ID,
          );
        if (operation !== "redeem") return null;
        signsIn(test.fake);
        return connectedEnvelope(call);
      },
    });
    await connectWithHeader();
    await untilWaiting();

    const code = await enterReturnCode();
    await waitFor(() => expect(document.activeElement).toBe(code));
    press("Back");
    expect(dialog().queryByLabelText("Return code")).toBeNull();
    expect(dialog().getByRole("button", { name: "Cancel" })).toBeTruthy();

    type(await enterReturnCode(), "abcdefgh");
    const connect = dialog().getByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    fireEvent.click(connect);
    expect(await screen.findByText("Acme connected")).toBeTruthy();
    expect(
      test.wire.attemptCalls().find(({ operation }) => operation === "redeem")
        ?.body,
    ).toMatchObject({ proof: { kind: "code", code: "ABCDEFGH" } });
  });

  it("shows the code box while it waits on the website, where nothing else returns", async () => {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    await mountBrowserForm({});
    await connectWithHeader();

    expect(await dialog().findByLabelText("Return code")).toBeTruthy();
    expect(
      dialog().getByText(CONNECTOR_LIST_COPY.typeReturnCode("Acme")),
    ).toBeTruthy();
    expect(dialog().getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(dialog().queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("comes back filled once the server answered the cancel, changes the same connector on the next press, and takes No login", async () => {
    const cancel = held();
    const cancelled: WireCall[] = [];
    const { fake, wire, runtime } = await mountBrowserForm({
      attempt: (call, operation) => {
        if (operation !== "cancel") return null;
        cancelled.push(call);
        return cancelled.length === 1 ? cancel.answer : null;
      },
    });
    await connectWithHeader();
    await untilWaiting();

    press("Cancel");
    await waitFor(() => expect(cancelled).toHaveLength(1));
    expect(
      dialog().getByText("Finish signing in to Acme in your browser"),
    ).toBeTruthy();
    expect(screen.queryByText("Sign-in wasn’t finished")).toBeNull();
    for (const call of cancelled)
      cancel.release(wireEnvelope(call, { kind: "cancelled" }, WIRE_PHASE_ID));

    expect(await screen.findByText("Sign-in wasn’t finished")).toBeTruthy();
    expect(field("Name").value).toBe("Acme");
    expect(field("Header name").value).toBe("X-Workspace");
    expect(field("Header value").value).toBe("acme-team");
    expect(document.activeElement).toBe(
      dialog().getByRole("button", { name: "Connect" }),
    );

    press("Connect");
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
    expect(wire.prepares()).toHaveLength(2);
    expect(fake.saves().map(({ method, path }) => [method, path])).toEqual([
      ["POST", `${BASE}/mcp-servers`],
      ["PATCH", `${BASE}/mcp-servers/${NEW_ID}`],
    ]);

    await untilWaiting();
    press("Cancel");
    await screen.findByText("Sign-in wasn’t finished");
    fireEvent.click(dialog().getByRole("radio", { name: "No login" }));
    press("Add");

    expect(await screen.findByText("Acme added")).toBeTruthy();
    const [saved, switchedOn] = fake.saves().slice(2);
    expect(saved).toMatchObject({ method: "PATCH", body: { signIn: "none" } });
    expect(switchedOn).toMatchObject({
      method: "PUT",
      path: `${BASE}/items/mcp_server`,
      body: { value: { mcpServerId: NEW_ID } },
    });
    expect(runtime.opened).toHaveLength(2);
  });
});
