import {
  ADDRESS,
  BASE,
  checked,
  connectorRow,
  field,
  held,
  json,
  KEY,
  mountFormAuthn,
  NEW_ID,
  openForm,
  paste,
  press,
  type FormAuthn,
} from "./custom-connector-form-test-support";
import { createElement } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { mountBrowserForm } from "./custom-connector-browser-test-support";
import { withHeldConnectorNotifications } from "./environment-connectors-support";
import { poolSource } from "./team-configuration-test-support";

const EMPTY = { servers: [], secrets: [], host: {} };

function creates(fake: FormAuthn) {
  return fake
    .saves()
    .filter(
      (sent) => sent.method === "POST" && sent.path === `${BASE}/mcp-servers`,
    );
}

function idle(fake: FormAuthn): Promise<void> {
  return waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));
}

async function filled(text: string): Promise<void> {
  paste(text);
  await waitFor(() => expect(field("Name").value).toBe("Acme"));
}

describe("One write for each press of the custom connector form", () => {
  it("sends one create for two presses made before the first has drawn", async () => {
    const fake = mountFormAuthn(EMPTY);
    const create = held();
    fake.check = () => checked({ signIn: "none" });
    fake.create = () => create.answer;
    fake.render();
    await openForm();
    await filled(ADDRESS);

    // Its words change once pressed; it is the same button.
    const add = within(screen.getByRole("dialog")).getByRole("button", {
      name: "Add",
    });
    await withHeldConnectorNotifications(async () => {
      fireEvent.click(add);
      await waitFor(() => expect(creates(fake)).toHaveLength(1));
      fireEvent.click(add);
      create.release(
        json(201, {
          server: connectorRow({ serverId: NEW_ID, name: "Acme" }),
        }),
      );
      await idle(fake);
    });

    expect(await screen.findByText("Acme connected")).toBeTruthy();
    expect(creates(fake)).toHaveLength(1);
  });

  it("sends no save once the form is closed during the key's try", async () => {
    const fake = mountFormAuthn(EMPTY);
    const trial = held();
    fake.check = (body) => ("key" in body ? trial.answer : checked({}));
    fake.render();
    await openForm();
    await filled(`${ADDRESS}\nAPI key: ${KEY}`);
    press("Add");
    await waitFor(() => expect(fake.checks()).toHaveLength(2));

    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    trial.release(checked({ accepted: true }));
    await idle(fake);

    expect(fake.saves()).toEqual([]);
  });

  it("opens no browser once the form is closed during the save", async () => {
    const { fake, wire, runtime } = await mountBrowserForm({});
    const gate = Promise.withResolvers<void>();
    const { create } = fake;
    fake.create = (body) => gate.promise.then(() => create(body));
    await openForm();
    await filled(ADDRESS);
    press("Connect");
    await waitFor(() => expect(creates(fake)).toHaveLength(1));

    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    gate.resolve();
    // The save's answer is in: the page has read the new connector.
    await screen.findByRole("button", { name: "More for Acme", hidden: true });
    await idle(fake);
    await waitFor(() => expect(fake.harness.queryClient.isFetching()).toBe(0));

    expect(wire.prepares()).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  it("sends no save, and says so, when the right to edit is lost during the key's try", async () => {
    const fake = mountFormAuthn(EMPTY);
    const trial = held();
    fake.check = (body) => ("key" in body ? trial.answer : checked({}));
    const page = (source: ConfigurationSource) =>
      createElement(
        ConfigurationSourceContext.Provider,
        { value: source },
        createElement(EnvironmentMcpServersPage),
      );
    const view = render(page(poolSource("editor")), {
      wrapper: fake.harness.Wrapper,
    });
    await openForm();
    await filled(`${ADDRESS}\nAPI key: ${KEY}`);
    press("Add");
    await waitFor(() => expect(fake.checks()).toHaveLength(2));

    view.rerender(page(poolSource("viewer")));
    trial.release(checked({ accepted: true }));
    await idle(fake);

    expect(fake.saves()).toEqual([]);
    expect(
      await screen.findByText("You can’t change connectors here any more"),
    ).toBeTruthy();
  });
});
