import {
  addressBox,
  ADDRESS,
  checked,
  field,
  KEY,
  mountFormAuthn,
  NEW_ID,
  openForm,
  paste,
  press,
  serveServices,
  type,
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
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { PortalConcealmentProvider } from "@/components/ui/portal-concealment-context";
import { mountConnectorReturns } from "./connector-return-runtime-test-support";
import { pastedTokenServer } from "./environment-connectors-plain-row-fixtures";
import {
  defaultSlackStartEntry,
  serverDeclaration,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import { githubAccount, githubRow } from "./environment-connectors-support";

const EMPTY = { servers: [], secrets: [], host: {} };
const LINEAR = "https://mcp.linear.app/mcp";
const GITHUB = "https://api.githubcopilot.com/mcp/";

function searchBox(): Promise<HTMLInputElement> {
  return screen.findByRole<HTMLInputElement>("searchbox", {
    name: "Search connectors",
    // An open dialog hides the page behind it.
    hidden: true,
  });
}

function idle(fake: FormAuthn): Promise<void> {
  return waitFor(() => expect(fake.harness.queryClient.isFetching()).toBe(0));
}

describe("The custom connector form on the Connectors page", () => {
  it("reads a search that finds nothing into the box, and clears the search once the connector is added", async () => {
    const fake = mountFormAuthn(EMPTY);
    fake.check = () => checked({ signIn: "none" });
    fake.render();
    type(await searchBox(), ADDRESS);
    fireEvent.click(
      await screen.findByRole("button", { name: `Add “${ADDRESS}” as custom` }),
    );
    await screen.findByRole("dialog");
    expect(addressBox().value).toBe(ADDRESS);
    await waitFor(() => expect(field("Name").value).toBe("Acme"));
    expect(fake.checks()).toEqual([{ url: ADDRESS }]);
    expect((await searchBox()).value).toBe(ADDRESS);

    press("Add");
    expect(await screen.findByText("Acme connected")).toBeTruthy();
    expect((await searchBox()).value).toBe("");
  });

  it("offers a free name for a Slack key while the hidden server still owns its name", async () => {
    const slack = { ...defaultSlackStartEntry(), name: "Slack!" };
    const address = slack.url ?? "";
    const fake = mountFormAuthn({ ...EMPTY, servers: [slack] });
    fake.rows.set(slack.serverId, {
      ...startedOAuthAuthnServer(slack),
      omittedFromComputers: true,
    });
    serveServices(fake, [
      { ...slackServiceRow(slack.serverId, true), tools: null },
    ]);
    fake.check = () => checked({ signIn: "key", accepted: true, tools: 1 });
    const create = fake.create;
    fake.create = (body) => {
      const saved = serverDeclaration(NEW_ID, String(body.name), address, {
        key: "slack-2",
        revision: 1,
        toolToggles: {},
        offFor: [],
      });
      fake.servers.push(saved);
      fake.rows.set(NEW_ID, pastedTokenServer(saved));
      return create(body);
    };
    fake.render();
    await idle(fake);
    await openForm();
    paste(address);
    await waitFor(() => expect(field("Name").value).toBe("slack-2"));
    type(field("API key"), KEY);
    press("Add");
    await screen.findByText("Slack 2");
    expect(fake.saves()[0]?.body).toMatchObject({ name: "slack-2", pat: KEY });
  });

  it("keeps everything typed while the page is out of sight", async () => {
    const fake = mountFormAuthn(EMPTY);
    const page = (concealed: boolean) =>
      createElement(
        PortalConcealmentProvider,
        { value: concealed },
        createElement(EnvironmentMcpServersPage),
      );
    const view = render(page(false), { wrapper: fake.harness.Wrapper });
    await openForm();
    paste(ADDRESS);
    await waitFor(() => expect(field("Name").value).toBe("Acme"));
    type(field("Name"), "Acme tools");
    type(field("API key"), "typed-key");
    press("+ Add header");
    type(field("Header name"), "X-Workspace");
    type(field("Header value"), "acme-team");

    view.rerender(page(true));
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(page(false));

    await screen.findByRole("dialog");
    expect(addressBox().value).toBe(ADDRESS);
    expect(field("Name").value).toBe("Acme tools");
    expect(field("API key").value).toBe("typed-key");
    expect(field("Header name").value).toBe("X-Workspace");
    expect(field("Header value").value).toBe("acme-team");
    expect(fake.checks()).toHaveLength(1);
  });

  it.each([
    { name: "Linear", id: "linear", address: LINEAR },
    { name: "GitHub", id: "github", address: GITHUB },
  ])(
    "connects $name itself when its address is pasted, with the search cleared",
    async ({ name, id, address }) => {
      const fake = mountFormAuthn(EMPTY);
      serveServices(fake, [
        { ...slackServiceRow(null, false), catalogueId: "linear", tools: null },
        githubRow([], false),
      ]);
      const { wire } = await mountConnectorReturns(fake.harness, {});
      fake.render();
      await screen.findByRole("button", { name: `Connect ${name}` });
      type(await searchBox(), "li");
      await openForm();
      paste(address);
      press(`Use ${name}`);

      await waitFor(() => expect(wire.prepares()).toHaveLength(1));
      expect(wire.prepares()[0]?.body).toMatchObject({
        selection: { catalogueId: id },
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect((await searchBox()).value).toBe("");
      expect(fake.saves()).toEqual([]);
      expect(fake.checks()).toEqual([]);
    },
  );

  it("does not offer a service that is connected here", async () => {
    const fake = mountFormAuthn(EMPTY);
    fake.check = () => checked({ signIn: "browser" });
    serveServices(fake, [
      { ...slackServiceRow(null, true), catalogueId: "linear", tools: null },
      githubRow([githubAccount(1, {})], true),
    ]);
    fake.render();
    await idle(fake);
    await openForm();
    for (const [name, address] of [
      ["Linear", LINEAR],
      ["GitHub", GITHUB],
    ]) {
      paste(address);
      await waitFor(() =>
        expect(fake.checks()).toContainEqual({ url: address }),
      );
      expect(
        within(screen.getByRole("dialog")).queryByRole("button", {
          name: `Use ${name}`,
        }),
      ).toBeNull();
    }
  });
});
