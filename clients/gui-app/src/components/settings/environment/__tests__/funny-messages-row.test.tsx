import "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
const example =
  "“I’m in airplane mode, without the airplane. I’ll answer when I land.”";
const mark = "Funny message example";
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

async function openMenu() {
  const more = await screen.findByRole("button", { name: "More" });
  expect(screen.queryByRole("switch", { name })).toBeNull();
  fireEvent.click(more);
  return screen.findByRole("switch", { name });
}

describe("Funny messages on the Connectors page", () => {
  it("waits for the item and the save’s reread, then uses the new revision", async () => {
    const { harness, show, onRead } = page("editor");
    let current = row(false, 7);
    const writes: unknown[] = [];
    const read = Promise.withResolvers<void>();
    const reread = Promise.withResolvers<void>();
    let readingSave = false;
    onRead(async () => {
      await read.promise;
      if (writes.length === 1) {
        readingSave = true;
        await reread.promise;
      }
      return json(200, { items: [current] });
    });
    harness.cloudResponses.set(put, (request) => {
      writes.push(request.body);
      current = writes.length === 1 ? row(true, 8) : row(false, 9);
      return json(200, {
        item: current,
        replayed: false,
        revision: current.revision,
      });
    });
    show();
    await screen.findByRole("searchbox", { name: "Search connectors" });
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    read.resolve();
    const control = await openMenu();
    expect(control.getAttribute("aria-checked")).toBe("false");
    const save = holdNext(harness, put);
    fireEvent.click(control);
    await save.asked();
    expect(control.hasAttribute("disabled")).toBe(true);
    expect(control.getAttribute("aria-checked")).toBe("true");
    save.release(null);
    await waitFor(() => expect(readingSave).toBe(true));
    expect(control.hasAttribute("disabled")).toBe(true);
    expect(control.getAttribute("aria-checked")).toBe("true");
    reread.resolve();
    await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
    expect(control.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(control);
    await settled(harness);
    expect(writes).toEqual([
      expect.objectContaining({
        key: "messages",
        os: null,
        value: { funny: true },
        revision: 7,
      }),
      expect.objectContaining({ value: { funny: false }, revision: 8 }),
    ]);
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("starts on in Personal and creates the missing item while filtering connectors", async () => {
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
    const search = await screen.findByRole("searchbox", {
      name: "Search connectors",
    });
    fireEvent.change(search, { target: { value: "Slack" } });
    expect((await openMenu()).getAttribute("aria-checked")).toBe("true");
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
    [500, {}, "Couldn't save. Try again."],
  ] as const)(
    "puts back a change refused with %i and says why",
    async (status, body, message) => {
      const { harness, show, onRead } = page("editor");
      onRead(() => json(200, { items: [] }));
      harness.cloudResponses.set(put, () => json(status, body));
      show();
      const control = await openMenu();
      fireEvent.click(control);
      await screen.findByText(message);
      await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
      expect(control.getAttribute("aria-checked")).toBe("true");
    },
  );

  it("shows the changed item after a conflict and waits for that read", async () => {
    const { harness, show, onRead } = page("editor");
    onRead(() => json(200, { items: [row(true, 7)] }));
    const reread = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(put, () => {
      onRead(() => reread.promise);
      return json(409, { code: "revision_conflict", current: null });
    });
    show();
    const control = await openMenu();
    fireEvent.click(control);
    await screen.findByText("Changed by another member a moment ago");
    expect(control.hasAttribute("disabled")).toBe(true);
    reread.resolve(json(200, { items: [row(false, 9)] }));
    await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("checks whether a save landed after losing its answer", async () => {
    const { harness, show, onRead } = page("editor");
    onRead(() => json(200, { items: [row(false, 7)] }));
    const reread = Promise.withResolvers<EnvironmentTransportAnswer>();
    let checking = false;
    harness.cloudResponses.set(put, () => {
      onRead(() => {
        checking = true;
        return reread.promise;
      });
      throw new Error("The connection closed after the write.");
    });
    show();
    const control = await openMenu();
    fireEvent.click(control);
    await waitFor(() => expect(checking).toBe(true));
    expect(control.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByText("Couldn't save. Try again.")).toBeNull();
    reread.resolve(json(200, { items: [row(true, 8)] }));
    await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText("Couldn't save. Try again.")).toBeNull();
  });

  it("uses the saved value and revision if the reread fails", async () => {
    const { harness, show, onRead } = page("editor");
    onRead(() => json(200, { items: [row(true, 7)] }));
    const writes: unknown[] = [];
    harness.cloudResponses.set(put, (request) => {
      writes.push(request.body);
      onRead(() => json(500, {}));
      const item = writes.length === 1 ? row(false, 8) : row(true, 9);
      return json(200, { item, revision: item.revision, replayed: false });
    });
    show();
    const control = await openMenu();
    fireEvent.click(control);
    await settled(harness);
    await waitFor(() => expect(control.hasAttribute("disabled")).toBe(false));
    expect(control.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(control);
    await settled(harness);
    expect(writes[1]).toMatchObject({ revision: 8, value: { funny: true } });
    onRead(() => json(200, { items: [row(false, 10)] }));
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("false"),
    );
  });

  it("leaves a lost save error behind when the revision changes", async () => {
    const { harness, show, onRead } = page("editor");
    const error = "Couldn't save. Try again.";
    onRead(() => json(200, { items: [row(false, 7)] }));
    harness.cloudResponses.set(put, () => {
      onRead(() => json(500, {}));
      throw new Error("Connection lost");
    });
    show();
    const control = await openMenu();
    fireEvent.click(control);
    await screen.findByText(error);
    expect(control.getAttribute("aria-checked")).toBe("false");

    onRead(() => json(200, { items: [row(true, 8)] }));
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("true"),
    );
    expect(screen.queryByText(error)).toBeNull();

    onRead(() => json(200, { items: [row(false, 9)] }));
    await act(() => harness.queryClient.invalidateQueries());
    await waitFor(() =>
      expect(control.getAttribute("aria-checked")).toBe("false"),
    );
    expect(screen.queryByText(error)).toBeNull();
  });

  it("keeps the last value visible when a background read fails", async () => {
    const { harness, show, onRead } = page("editor");
    onRead(() => json(200, { items: [row(false, 7)] }));
    show();
    await openMenu();
    let failed = false;
    onRead(() => {
      failed = true;
      return json(500, {});
    });
    await act(() => harness.queryClient.invalidateQueries());
    expect(failed).toBe(true);
    expect(
      screen.getByRole("switch", { name }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("opens the example by keyboard even for a viewer and closes it before More", async () => {
    const user = userEvent.setup();
    const { show, onRead } = page("viewer");
    onRead(() => json(200, { items: [] }));
    show();
    const more = await screen.findByRole("button", { name: "More" });
    expect(screen.queryByRole("button", { name: "Add custom" })).toBeNull();
    act(() => more.focus());
    await user.keyboard("{Enter}");
    const info = await screen.findByRole("button", { name: mark });
    const control = screen.getByRole("switch", { name });
    expect(control.hasAttribute("disabled")).toBe(true);
    expect(
      document.getElementById(info.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(example);
    expect(screen.queryByRole("dialog", { name: mark })).toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(info);
    expect(
      (await screen.findByRole("dialog", { name: mark })).textContent.replace(
        /\s+/g,
        " ",
      ),
    ).toBe(example);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: mark })).toBeNull(),
    );
    expect(screen.getByRole("switch", { name })).toBe(control);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("switch", { name })).toBeNull(),
    );
  });

  it("opens the example on tap without changing the switch and dismisses it outside", async () => {
    const user = userEvent.setup();
    const { harness, show, onRead } = page("editor");
    onRead(() => json(200, { items: [row(false, 1)] }));
    show();
    const more = await screen.findByRole("button", { name: "More" });
    await user.pointer({ keys: "[TouchA]", target: more });
    const info = await screen.findByRole("button", { name: mark });
    await user.pointer({ keys: "[TouchB]", target: info });
    expect(
      (await screen.findByRole("dialog", { name: mark })).textContent.replace(
        /\s+/g,
        " ",
      ),
    ).toBe(example);
    expect(
      screen.getByRole("switch", { name }).getAttribute("aria-checked"),
    ).toBe("false");
    await user.pointer({ keys: "[TouchC]", target: screen.getByText(name) });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: mark })).toBeNull(),
    );
    expect(
      screen.getByRole("switch", { name }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      harness.cloudRequests.some((request) => request.method === "PUT"),
    ).toBe(false);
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
      expect(screen.queryByRole("button", { name: "More" })).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );
});
