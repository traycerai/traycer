// The custom connector form with the real browser sign-in behind it.
import {
  ADDRESS,
  checked,
  field,
  mountFormAuthn,
  NEW_ID,
  openForm,
  paste,
  press,
  type,
  type FormAuthn,
} from "./custom-connector-form-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";
import {
  mountConnectorReturns,
  WIRE_PHASE_ID,
  wireEnvelope,
  type ConnectorReturnWireOptions,
  type WireCall,
} from "./connector-return-runtime-test-support";
import { declaredServer } from "./mcp-skills-test-support";

export function dialog() {
  return within(screen.getByRole("dialog"));
}

export const WAITING = "Finish signing in to Acme in your browser";
export const WAITS_FOR_SIGN_IN = { authType: "OAUTH", status: "DISCONNECTED" };
/** authn's row once the browser sign-in finished. It never tells of the headers. */
export const SIGNED_IN = {
  authType: "OAUTH",
  status: "CONNECTED",
  credentials: {
    pat: { present: true, secretId: "relay-key" },
    customHeaders: { present: false, secretId: null },
    oauth: { present: true },
  },
};

/** authn writes the item itself once the sign-in finishes. */
export function signsIn(fake: FormAuthn): void {
  fake.servers.splice(
    0,
    1,
    declaredServer({ serverId: NEW_ID, name: "Acme", url: ADDRESS }),
  );
  fake.rows.set(NEW_ID, SIGNED_IN);
}

export function connectedEnvelope(call: WireCall) {
  return wireEnvelope(
    call,
    {
      kind: "connected",
      actionSnapshot: {
        tools: { serverId: NEW_ID, updatedAt: "1970-01-01T00:00:00.010Z" },
        install: null,
      },
      githubLink: null,
    },
    WIRE_PHASE_ID,
  );
}

/** authn lists the connector once it is created, signed in or not. */
function listsWhatItCreates(fake: FormAuthn): void {
  const create = fake.create;
  fake.create = (body) => {
    fake.servers.push(
      declaredServer({
        serverId: NEW_ID,
        name: String(body.name),
        url: ADDRESS,
        item: null,
      }),
    );
    fake.rows.set(NEW_ID, WAITS_FOR_SIGN_IN);
    return create(body);
  };
}

export async function mountBrowserForm(
  overrides: Partial<ConnectorReturnWireOptions>,
) {
  const fake = mountFormAuthn({ servers: [], secrets: [], host: {} });
  fake.check = (body) =>
    checked("headers" in body ? {} : { signIn: "browser" });
  listsWhatItCreates(fake);
  const connectors = await mountConnectorReturns(fake.harness, overrides);
  fake.render();
  return { fake, ...connectors };
}

export async function connectWithHeader(): Promise<void> {
  await openForm();
  paste(ADDRESS);
  await waitFor(() => expect(field("Name").value).toBe("Acme"));
  press("+ Add header");
  type(field("Header name"), "X-Workspace");
  type(field("Header value"), "acme-team");
  press("Connect");
}

/** Once the browser is open, the form offers the other ways on. */
export async function untilWaiting(): Promise<HTMLElement> {
  return dialog().findByRole("button", { name: "Having trouble?" });
}

export async function enterReturnCode(): Promise<HTMLInputElement> {
  fireEvent.keyDown(await untilWaiting(), { key: "Enter" });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Enter return code" }),
  );
  return dialog().findByLabelText<HTMLInputElement>("Return code");
}
