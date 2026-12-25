import {
  BASE,
  checked,
  field,
  json,
  KEY,
  mountFormAuthn,
  press,
  SAVED_ID,
  held,
  serveServices,
  toolsOnlyService,
  type,
} from "./custom-connector-form-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { WAITS_FOR_SIGN_IN } from "./custom-connector-browser-test-support";
import { declaredServer } from "./mcp-skills-test-support";
import { controlTeamSignIn } from "./team-configuration-test-support";
import { EnvironmentMcpServersPage } from "../environment-mcp-servers";

const EMPTY = { servers: [], secrets: [], host: {} };

const SQUARE_URL = "https://mcp.squareup.com/sse";
const LISTED_SQUARE: EnvironmentConnectorSummary = {
  ...toolsOnlyService("square"),
  tools: { status: "disconnected", serverId: SAVED_ID },
  actionSnapshot: {
    tools: { serverId: SAVED_ID, updatedAt: "2026-12-12T08:30:00.000Z" },
    install: null,
  },
};

function dialog() {
  return within(screen.getByRole("dialog"));
}

describe("A service that takes only a key", () => {
  it("asks for the key and nothing else, and saves it under the service's own name", async () => {
    const fake = mountFormAuthn(EMPTY);
    serveServices(fake, [toolsOnlyService("square")]);
    fake.check = () => checked({ accepted: true, tools: 3 });
    fake.render();
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect Square" }),
    );
    await screen.findByRole("dialog");
    expect(dialog().getByRole("heading", { name: "Add Square" })).toBeTruthy();
    expect(dialog().queryAllByRole("textbox")).toEqual([]);
    expect(dialog().queryAllByRole("radio")).toEqual([]);
    type(field("API key"), KEY);
    press("Add");

    expect(await screen.findByText("Square connected")).toBeTruthy();
    expect(fake.saves().map(({ method, path }) => [method, path])).toEqual([
      ["POST", `${BASE}/mcp-servers`],
      ["PUT", `${BASE}/items/mcp_server`],
    ]);
    expect(fake.saves()[0]?.body).toMatchObject({
      name: "square",
      url: SQUARE_URL,
      pat: KEY,
    });
  });

  it("saves nothing once the sign-in Add was pressed on ends during the try", async () => {
    const fake = mountFormAuthn(EMPTY);
    const signIn = controlTeamSignIn(fake.harness);
    serveServices(fake, [toolsOnlyService("square")]);
    const trial = held();
    fake.check = () => trial.answer;
    fake.render();
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect Square" }),
    );
    await screen.findByRole("dialog");
    type(field("API key"), KEY);
    press("Add");
    await waitFor(() =>
      expect(
        fake.writes().filter(({ path }) => path.endsWith("/check")),
      ).toHaveLength(1),
    );

    signIn.reenter();
    act(() => trial.release(checked({ accepted: true })));
    expect(
      await dialog().findByText("Couldn’t add this connector. Try again."),
    ).toBeTruthy();
    expect(fake.saves()).toEqual([]);
  });

  it("sends nothing while the page's two reads disagree about the service", async () => {
    const fake = mountFormAuthn(EMPTY);
    serveServices(fake, [toolsOnlyService("square")]);
    fake.render();
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect Square" }),
    );
    await screen.findByRole("dialog");
    type(field("API key"), KEY);

    // Someone else added it. The list hasn't shown it yet.
    serveServices(fake, [LISTED_SQUARE]);
    await act(() => fake.harness.queryClient.invalidateQueries());
    const add = dialog().getByRole("button", { name: "Add" });
    await waitFor(() => expect(add.getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(add);
    expect(fake.harness.queryClient.isMutating()).toBe(0);
    expect(fake.writes()).toEqual([]);
    expect(field("API key").value).toBe(KEY);
  });

  it.each([
    {
      ends: "refused",
      item: () => json(409, { code: "name_taken" }),
      line: "Token saved. Square is off. Check its token and try turning it on again.",
    },
    {
      ends: "unknown",
      item: () => Promise.reject(new Error("The connection dropped.")),
      line: "Token saved. Couldn't confirm whether Square is on. Refresh and check.",
    },
  ])(
    "says on the page that a saved key is not switched on: $ends",
    async ({ item, line }) => {
      const fake = mountFormAuthn({
        ...EMPTY,
        servers: [
          declaredServer({
            serverId: SAVED_ID,
            name: "square",
            url: SQUARE_URL,
            item: null,
          }),
        ],
      });
      fake.rows.set(SAVED_ID, WAITS_FOR_SIGN_IN);
      fake.check = () => checked({ accepted: true });
      fake.harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, item);
      fake.render();
      await waitFor(() =>
        expect(fake.harness.queryClient.isFetching()).toBe(0),
      );
      fireEvent.click(await screen.findByRole("button", { name: /^Connect/ }));
      await screen.findByRole("dialog");
      type(field("API key"), KEY);
      press("Add");

      expect(await screen.findByText(line)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(fake.saves()[0]).toMatchObject({
        method: "PATCH",
        path: `${BASE}/mcp-servers/${SAVED_ID}`,
        body: { pat: KEY },
      });
    },
  );

  // Saved header values are not here to try the key with; a key alone is tried
  // with its own header.
  it.each([
    ["its saved headers", ["X-Workspace"], []],
    [
      "its key's own header",
      [],
      [{ url: SQUARE_URL, key: KEY, keyHeader: "X-Square-Key" }],
    ],
  ])(
    "keeps %s when only the key is saved",
    async (_kept, headerNames, tried) => {
      const fake = mountFormAuthn({
        ...EMPTY,
        servers: [
          declaredServer({
            serverId: SAVED_ID,
            name: "square",
            url: SQUARE_URL,
            item: null,
          }),
        ],
      });
      fake.rows.set(SAVED_ID, {
        ...WAITS_FOR_SIGN_IN,
        credentials: {
          pat: { present: false, secretId: null },
          customHeaders: { present: true, secretId: null },
          oauth: { present: false },
        },
      });
      fake.signIn = () =>
        json(200, {
          signIn: "key",
          keyHeader: "X-Square-Key",
          secret: null,
          headerNames,
        });
      fake.check = () => checked({ accepted: true });
      serveServices(fake, [LISTED_SQUARE]);
      // Saved headers leave the row nothing to press; a visit to connect does.
      render(
        <EnvironmentMcpServersPage
          visit={{
            catalogueId: "square",
            environmentId: "env-a",
            claimStart: () => false,
            onReturn: () => undefined,
          }}
        />,
        { wrapper: fake.harness.Wrapper },
      );
      const start = await screen.findByRole("button", {
        name: "Continue in browser",
      });
      await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
      fireEvent.click(start);
      await screen.findByRole("dialog");
      const key = await waitFor(() => field("API key"));
      await waitFor(() => expect(document.activeElement).toBe(key));
      type(key, KEY);
      press("Add");

      await waitFor(() => expect(fake.saves().length).toBeGreaterThan(0));
      expect(fake.saves()[0]?.method).toBe("PATCH");
      expect(fake.saves()[0]?.body).not.toHaveProperty("customHeaders");
      expect(fake.saves()[0]?.body).toMatchObject({
        signIn: "key",
        keyHeader: "X-Square-Key",
        pat: KEY,
      });
      expect(
        fake
          .writes()
          .filter(({ path }) => path.endsWith("/check"))
          .map(({ body }) => body),
      ).toEqual(tried);
    },
  );
});
