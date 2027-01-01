import "./environment-mcp-servers-test-support";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { withRouter } from "@/__tests__/connector-router";
import { EnvironmentMcpServersPage } from "../environment-mcp-servers";
import {
  holdNext,
  mountServiceRowsOf,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  configurationItem,
  personalPoolSource,
  poolSource,
} from "./team-configuration-test-support";

const name = "Funny messages when a bot can’t answer";
const items = "/api/v3/environments/env-a/items";
const put = `PUT ${items}/bot_messages`;

function row(funny: boolean, revision: number) {
  return configurationItem({
    kind: "bot_messages",
    key: "messages",
    value: { funny },
    revision,
  });
}

function page(role: "personal" | "editor" | "viewer") {
  const source =
    role === "personal"
      ? { ...personalPoolSource(), environmentId: "env-a" }
      : poolSource(role);
  const harness = mountServiceRowsOf(source, () => []);
  return {
    harness,
    onRead: (
      read: () =>
        | EnvironmentTransportAnswer
        | Promise<EnvironmentTransportAnswer>,
    ) => {
      harness.cloudResponses.set(`GET ${items}`, (request) =>
        new URL(request.url).searchParams.get("kind") === "bot_messages"
          ? read()
          : json(200, { items: [] }),
      );
    },
    show: () =>
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) }),
  };
}

function json(status: number, body: unknown) {
  return { status, text: JSON.stringify(body) };
}

describe("Funny messages on the Connectors page", () => {
  it("waits for the item, then saves the displayed revision and reads the new value", async () => {
    const { harness, show, onRead } = page("editor");
    let current = row(false, 7);
    const writes: unknown[] = [];
    const read = Promise.withResolvers<void>();
    onRead(async () => {
      await read.promise;
      return json(200, { items: [current] });
    });
    harness.cloudResponses.set(put, (request) => {
      writes.push(request.body);
      current = row(true, 8);
      return json(200, { item: current, replayed: false, revision: 8 });
    });
    show();
    await screen.findByRole("searchbox", { name: "Search connectors" });
    expect(screen.queryByRole("switch", { name })).toBeNull();
    read.resolve();
    const control = await screen.findByRole("switch", { name });
    expect(control.getAttribute("aria-checked")).toBe("false");
    const save = holdNext(harness, put);
    fireEvent.click(control);
    await save.asked();
    expect(control.hasAttribute("disabled")).toBe(true);
    expect(control.getAttribute("aria-checked")).toBe("true");
    save.release(null);
    await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
    expect(writes).toEqual([
      expect.objectContaining({
        key: "messages",
        os: null,
        value: { funny: true },
        revision: 7,
      }),
    ]);
    expect(control.getAttribute("aria-checked")).toBe("true");
  });

  it("starts on in Personal, hides while searching and creates the missing item", async () => {
    const { harness, show, onRead } = page("personal");
    const writes: unknown[] = [];
    onRead(() =>
      json(200, { items: writes.length === 0 ? [] : [row(false, 1)] }),
    );
    harness.cloudResponses.set(put, (request) => {
      writes.push(request.body);
      return json(200, { item: row(false, 1), revision: 1, replayed: false });
    });
    show();
    expect(
      (await screen.findByRole("switch", { name })).getAttribute(
        "aria-checked",
      ),
    ).toBe("true");
    const search = screen.getByRole("searchbox", { name: "Search connectors" });
    fireEvent.change(search, { target: { value: "Slack" } });
    expect(screen.queryByRole("switch", { name })).toBeNull();
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByRole("switch", { name }));
    await settled(harness);
    expect(
      screen.getByRole("switch", { name }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(writes).toEqual([
      expect.objectContaining({
        key: "messages",
        os: null,
        value: { funny: false },
        revision: null,
      }),
    ]);
  });

  it.each([
    [403, {}, "You no longer have access to change these settings."],
    [
      409,
      { code: "revision_conflict", current: null },
      "Changed by another member a moment ago",
    ],
    [500, {}, "Couldn't save. Try again."],
  ] as const)(
    "puts back a change refused with %i and says why",
    async (status, body, message) => {
      const { harness, show, onRead } = page("editor");
      onRead(() => json(200, { items: [] }));
      harness.cloudResponses.set(put, () => json(status, body));
      show();
      const control = await screen.findByRole("switch", { name });
      fireEvent.click(control);
      await screen.findByText(message);
      await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
      expect(control.getAttribute("aria-checked")).toBe("true");
    },
  );

  it("shows a viewer the disabled switch", async () => {
    const { show, onRead } = page("viewer");
    onRead(() => json(200, { items: [] }));
    show();
    expect(
      (await screen.findByRole("switch", { name })).hasAttribute("disabled"),
    ).toBe(true);
  });

  it.each([400, 404])(
    "leaves Connectors usable without the switch on %i",
    async (status) => {
      const { harness, show, onRead } = page("editor");
      onRead(() => json(status, { code: "kind_not_item_route" }));
      show();
      await screen.findByRole("searchbox", { name: "Search connectors" });
      await settled(harness);
      expect(
        harness.cloudRequests.some((request) =>
          request.url.endsWith("/items?kind=bot_messages"),
        ),
      ).toBe(true);
      expect(screen.queryByRole("switch", { name })).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );
});
