import {
  addressBox,
  ADDRESS,
  BASE,
  checked,
  connectorRow,
  field,
  held,
  json,
  mountFormAuthn,
  NEW_ID,
  openForm,
  paste,
  press,
  pressRowMenu,
  SAVED_ID,
  type,
  type FormAuthn,
} from "./custom-connector-form-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { responseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  declaredServer,
  hostMcpServer,
  providerState,
  reachableHost,
} from "./mcp-skills-test-support";

const NOT_STARTED = "Couldn’t start this command. Check it and try again.";
const COMMAND = "npx -y qa-browser";
const RUN = ["-y", "qa-browser"];

const toastError = vi.spyOn(toast, "error");

beforeEach(() => {
  toastError.mockClear();
});

type Start = ProviderMcpServer | Promise<ProviderMcpServer>;

function row(server: Partial<ProviderMcpServer>): ProviderMcpServer {
  return {
    ...hostMcpServer("any", []),
    transport: { type: "stdio", command: "npx", env: null },
    ...server,
  };
}

function failed(statusDetail: string | null): ProviderMcpServer {
  return row({ status: "disconnected", statusDetail });
}

const MISSING = failed("spawn timeout ENOENT");

interface CommandOptions {
  readonly servers: readonly EnvironmentMcpServerDeclaration[];
  readonly start: () => Start;
  readonly applied: boolean;
  /** The computer that is asked; this one by default. */
  readonly computer?: HostDirectoryEntry;
  /** The agents it has; Codex by default. */
  readonly agents?: readonly ProviderId[];
}

function mountCommands(options: CommandOptions): FormAuthn {
  const { computer } = options;
  const hostRow = async (name: string): Promise<ProviderMcpServer> => ({
    ...(await options.start()),
    name,
    transport: {
      type: "stdio",
      command:
        fake.servers.find((server) => server.item?.key === name)?.command ?? "",
      env: null,
    },
  });
  const fake: FormAuthn = mountFormAuthn({
    servers: options.servers,
    secrets: [],
    host: {
      ...(computer && {
        "environment.host.list": () => ({
          hosts: [{ ...reachableHost, hostId: computer.hostId }],
        }),
      }),
      "environment.readNow": () => ({ applied: options.applied }),
      "providers.list": async ({ native }) => {
        if (native?.kind === "mcpDiscover")
          return {
            providers: [],
            native: {
              ok: true as const,
              kind: "mcpDiscover" as const,
              server: await hostRow(native.serverName),
            },
          };
        return native === null
          ? {
              providers: (options.agents ?? ["codex"]).map((id) =>
                providerState(id, ["global"]),
              ),
              native: null,
            }
          : {
              providers: [],
              native: { ok: true as const, kind: "mcp" as const, servers: [] },
            };
      },
    },
  });
  const save = (serverId: string, body: Record<string, unknown>) => {
    const at = fake.servers.findIndex((server) => server.serverId === serverId);
    const revision = (fake.servers[at]?.item?.revision ?? 0) + 1;
    const name = String(body.name);
    const server = declaredServer({
      serverId,
      name,
      transport: "stdio",
      url: null,
      command: String(body.command),
      args: Array.isArray(body.args) ? body.args.map(String) : [],
      item: { key: name, revision, toolToggles: {}, offFor: [] },
    });
    fake.servers.splice(at === -1 ? fake.servers.length : at, 1, server);
    return json(200, { server: connectorRow(server) });
  };
  fake.create = (body) => save(NEW_ID, body);
  fake.patch = (body, serverId) => save(serverId, body);
  for (const id of [NEW_ID, SAVED_ID])
    fake.harness.cloudResponses.set(
      `DELETE ${BASE}/mcp-servers/${id}`,
      ({ body }) => {
        const at = fake.servers.findIndex((server) => server.serverId === id);
        const item = fake.servers[at]?.item;
        const seen = { item: { key: item?.key, revision: item?.revision } };
        if (JSON.stringify(body) !== JSON.stringify(seen))
          return json(409, { code: "revision_conflict" });
        fake.servers.splice(at, 1);
        return json(200, { deleted: true });
      },
    );
  return fake;
}

function saved(): EnvironmentMcpServerDeclaration {
  return declaredServer({
    serverId: SAVED_ID,
    name: "Browser",
    transport: "stdio",
    url: null,
    command: "npx",
    args: ["-y", "browser"],
  });
}

function failList({ harness }: FormAuthn): void {
  harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => json(500, {}));
}

function sent(fake: FormAuthn): string[] {
  return fake
    .saves()
    .filter(({ path }) => !path.includes("/items/"))
    .map(({ method, path }) => `${method} ${path}`);
}

async function add(command: string): Promise<void> {
  await openForm();
  paste(command);
  await screen.findByRole("textbox", { name: "Name" });
  type(field("Name"), "Browser");
  press("Add");
}

async function edit(command: string): Promise<void> {
  await pressRowMenu("Browser", "Edit");
  await screen.findByRole("textbox", { name: "Name" });
  type(addressBox(), command);
  press("Save");
}

function listReads({ harness }: FormAuthn): number {
  return harness.cloudRequests.filter(
    ({ method, url }) =>
      method === "GET" && new URL(url).pathname.endsWith("/mcp-servers"),
  ).length;
}

/** Until nothing the page sent is still unanswered. */
async function settledAnswers({ harness }: FormAuthn): Promise<void> {
  await waitFor(() => {
    expect(harness.queryClient.isFetching()).toBe(0);
    expect(harness.queryClient.isMutating()).toBe(0);
  });
}

const CREATE = `POST ${BASE}/mcp-servers`;
const PATCH_NEW = `PATCH ${BASE}/mcp-servers/${NEW_ID}`;
const DELETE_NEW = `DELETE ${BASE}/mcp-servers/${NEW_ID}`;
const PATCH_SAVED = `PATCH ${BASE}/mcp-servers/${SAVED_ID}`;

describe("Adding a command", () => {
  it("says it is connected only after a computer listed its tools", async () => {
    const answer = Promise.withResolvers<ProviderMcpServer>();
    const fake = mountCommands({
      servers: [],
      start: () => answer.promise,
      applied: true,
    });
    fake.render();
    await add(COMMAND);
    await waitFor(() => expect(sent(fake)).toEqual([CREATE]));
    expect(await screen.findByRole("button", { name: "Adding…" })).toBeTruthy();
    expect(screen.queryByText(/ (?:added|connected)$/u)).toBeNull();

    answer.resolve(row({ tools: hostMcpServer("any", ["open", "tap"]).tools }));
    expect(await screen.findByText("Browser connected")).toBeTruthy();
    expect(screen.getByText("2 tools")).toBeTruthy();
    press("Done");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fake)).toEqual([CREATE]);
  });

  it("keeps the form for one that can't start, and the next Add changes the same connector", async () => {
    let start = MISSING;
    const fake = mountCommands({
      servers: [],
      start: () => start,
      applied: true,
    });
    fake.render();
    await add(COMMAND);
    expect(await screen.findByText(NOT_STARTED)).toBeTruthy();
    expect(addressBox().value).toBe(COMMAND);
    expect(document.body.textContent).not.toContain("ENOENT");

    start = row({ tools: hostMcpServer("any", ["open"]).tools });
    type(addressBox(), "npx -y qa-browser-2");
    press("Add");
    expect(await screen.findByText("Browser connected")).toBeTruthy();
    expect(screen.getByText("1 tool")).toBeTruthy();
    expect(sent(fake)).toEqual([CREATE, PATCH_NEW]);
    expect(fake.saves()[1]?.body).toMatchObject({
      command: "npx",
      args: ["-y", "qa-browser-2"],
      item: { revision: 1 },
    });
    press("Done");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fake)).toEqual([CREATE, PATCH_NEW]);
  });

  it("is removed again by Cancel after it couldn't start", async () => {
    const fake = mountCommands({
      servers: [],
      start: () => MISSING,
      applied: true,
    });
    fake.render();
    await add(COMMAND);
    await screen.findByText(NOT_STARTED);
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(sent(fake)).toEqual([CREATE, DELETE_NEW]));
  });

  it("is removed by Escape while it still starts", async () => {
    const fake = mountCommands({
      servers: [],
      start: () => new Promise(() => undefined),
      applied: true,
    });
    fake.render();
    await add(COMMAND);
    await waitFor(() =>
      expect(
        fake.harness
          .paramsOf("providers.list")
          .some((params) => JSON.stringify(params).includes("mcpDiscover")),
      ).toBe(true),
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(sent(fake)).toEqual([CREATE, DELETE_NEW]));
  });

  it("is removed when Cancel was pressed before its save answered", async () => {
    const fake = mountCommands({
      servers: [],
      start: () => MISSING,
      applied: true,
    });
    const create = fake.create;
    const gate = held();
    let body: Record<string, unknown> = {};
    fake.create = (submitted) => {
      body = submitted;
      return gate.answer;
    };
    fake.render();
    await add(COMMAND);
    await waitFor(() => expect(sent(fake)).toEqual([CREATE]));
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    gate.release(await create(body));
    await waitFor(() => expect(sent(fake)).toEqual([CREATE, DELETE_NEW]));
  });

  it("isn't called connected when somebody else changed the command meanwhile", async () => {
    const fake = mountCommands({
      servers: [],
      start: () => row({ tools: hostMcpServer("any", ["open"]).tools }),
      applied: true,
    });
    const { create } = fake;
    fake.create = (body) => {
      const answer = create(body);
      fake.servers.splice(0, 1, {
        ...saved(),
        serverId: NEW_ID,
        command: "other",
      });
      return answer;
    };
    fake.render();
    await add(COMMAND);
    expect(await screen.findByText("Not checked yet")).toBeTruthy();
    expect(screen.queryByText("Browser connected")).toBeNull();
  });

  it("asks again when the computer takes longer than one answer may", async () => {
    let asked = 0;
    const fake = mountCommands({
      servers: [],
      start: () => {
        asked += 1;
        if (asked === 1) throw new Error(responseTimeoutMessage(30_000));
        return row({ tools: hostMcpServer("any", ["open"]).tools });
      },
      applied: true,
    });
    fake.render();
    await add(COMMAND);
    expect(await screen.findByText("Browser connected")).toBeTruthy();
    const refreshes = fake.harness
      .paramsOf("providers.list")
      .map((params) => JSON.stringify(params))
      .filter((params) => params.includes("mcpDiscover"))
      .map((params) => params.includes('"forceRefresh":true'));
    expect(refreshes).toEqual([true, false]);
  });

  it("is kept as a web address that takes a failed command's place", async () => {
    const fake = mountCommands({
      servers: [],
      start: () => MISSING,
      applied: true,
    });
    fake.check = () => checked({ signIn: "none", accepted: true, tools: 3 });
    fake.render();
    await add(COMMAND);
    await screen.findByText(NOT_STARTED);
    fake.patch = (body, serverId) =>
      json(200, {
        server: connectorRow({ serverId, name: String(body.name) }),
      });
    paste(ADDRESS);
    await waitFor(() => expect(fake.checks()).toHaveLength(1));
    press("Add");
    await waitFor(() => expect(sent(fake)).toEqual([CREATE, PATCH_NEW]));
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fake)).toEqual([CREATE, PATCH_NEW]);
  });

  it.each([
    ["repaired it", { args: ["-y", "browser"], revision: 2, offFor: [] }],
    // Its name's key stays the same, and so does the item with its revision.
    ["renamed it", { name: "browser", args: RUN, revision: 1, offFor: [] }],
    [
      "switched it off for an agent",
      { args: RUN, revision: 2, offFor: ["codex"] },
    ],
  ])("stays when somebody else %s before Cancel", async (_what, change) => {
    const fake = mountCommands({
      servers: [],
      start: () => MISSING,
      applied: true,
    });
    fake.render();
    await add(COMMAND);
    await screen.findByText(NOT_STARTED);
    const { offFor, revision, ...runs } = change;
    fake.servers.splice(0, 1, {
      ...saved(),
      ...runs,
      serverId: NEW_ID,
      item: { key: "Browser", revision, toolToggles: {}, offFor },
    });
    const before = listReads(fake);
    press("Cancel");
    await waitFor(() => expect(listReads(fake)).toBeGreaterThan(before));
    await settledAnswers(fake);
    expect(sent(fake)).toEqual([CREATE]);
    expect(fake.servers).toHaveLength(1);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("stays, with a word about it, when the list can't be read after Cancel", async () => {
    const fake = mountCommands({
      servers: [],
      start: () => MISSING,
      applied: true,
    });
    fake.render();
    await add(COMMAND);
    await screen.findByText(NOT_STARTED);
    failList(fake);
    press("Cancel");
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't remove this server."),
    );
    expect(sent(fake)).toEqual([CREATE]);
  });

  it("isn't saved again over a version somebody else changed", async () => {
    const fake = mountCommands({
      servers: [],
      start: () => MISSING,
      applied: true,
    });
    fake.render();
    await add(COMMAND);
    await screen.findByText(NOT_STARTED);
    fake.servers.splice(0, 1, {
      ...saved(),
      serverId: NEW_ID,
      item: { key: "Browser", revision: 2, toolToggles: {}, offFor: [] },
    });
    await act(() => fake.harness.queryClient.invalidateQueries());
    type(addressBox(), "npx -y qa-browser-2");
    press("Add");
    expect(
      await screen.findByText("This connector changed. Reopen it to edit."),
    ).toBeTruthy();
    expect(sent(fake)).toEqual([CREATE]);
    expect(fake.servers.map(({ args }) => args)).toEqual([["-y", "browser"]]);
  });

  it("stays, with a word about it, when Cancel can't tell whose it is by now", async () => {
    const fake = mountCommands({
      servers: [],
      start: () => MISSING,
      applied: true,
    });
    const { create } = fake;
    const gate = held();
    let body: Record<string, unknown> = {};
    fake.create = (submitted) => {
      body = submitted;
      return gate.answer;
    };
    fake.render();
    await add(COMMAND);
    await waitFor(() => expect(sent(fake)).toEqual([CREATE]));
    press("Cancel");
    failList(fake);
    gate.release(await create(body));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't remove this server."),
    );
    expect(sent(fake)).toEqual([CREATE]);
  });

  it.each([
    [
      "switched it off for an agent before the save answered",
      ["-y", "qa-browser"],
      ["codex"],
      false,
    ],
    ["repaired it between two answers", ["-y", "browser"], [], true],
  ])("stays when somebody else %s", async (_what, args, offFor, between) => {
    const fake = mountCommands({
      servers: [],
      start: () => MISSING,
      applied: true,
    });
    const { create } = fake;
    const gate = held();
    let body: Record<string, unknown> = {};
    fake.create = (submitted) => {
      body = submitted;
      return gate.answer;
    };
    fake.render();
    await add(COMMAND);
    await waitFor(() => expect(sent(fake)).toEqual([CREATE]));
    press("Cancel");
    const answer = await create(body);
    const change = () =>
      fake.servers.splice(0, 1, {
        ...saved(),
        args,
        serverId: NEW_ID,
        item: { key: "Browser", revision: 2, toolToggles: {}, offFor },
      });
    const list = `GET ${BASE}/mcp-servers`;
    const rows = fake.harness.cloudResponses.get(list);
    if (rows === undefined) throw new Error("No list");
    const before = listReads(fake);
    if (between)
      fake.harness.cloudResponses.set(list, (request) => {
        const asSaved = rows(request);
        // The page reads the list after the save, then the form does.
        if (listReads(fake) === before + 2) change();
        return asSaved;
      });
    else change();
    gate.release(answer);
    await waitFor(() => expect(listReads(fake)).toBeGreaterThan(before));
    await settledAnswers(fake);
    expect(sent(fake)).toEqual([CREATE]);
    expect(fake.servers).toHaveLength(1);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("isn't called connected, and names no computer, when its arguments changed while it started", async () => {
    const fake = mountCommands({
      servers: [],
      start: () => {
        fake.servers.splice(0, 1, {
          ...saved(),
          serverId: NEW_ID,
          item: { key: "Browser", revision: 2, toolToggles: {}, offFor: [] },
        });
        return row({ tools: hostMcpServer("any", ["open"]).tools });
      },
      applied: true,
      computer: mockRemoteHostEntry,
    });
    fake.render();
    await add(COMMAND);
    expect(await screen.findByText("Not checked yet")).toBeTruthy();
    expect(screen.queryByText("Browser connected")).toBeNull();
  });

  it("isn't called connected, and names no computer, after an answer that came after the minute", async () => {
    let restoreClock = () => {};
    onTestFinished(() => restoreClock());
    const fake = mountCommands({
      servers: [],
      start: () => {
        const late = Date.now() + 61_000;
        const clock = vi.spyOn(Date, "now").mockImplementation(() => late);
        restoreClock = () => clock.mockRestore();
        return row({ tools: hostMcpServer("any", ["open"]).tools });
      },
      applied: true,
      computer: mockRemoteHostEntry,
    });
    fake.render();
    await add(COMMAND);
    expect(await screen.findByText("Not checked yet")).toBeTruthy();
    expect(screen.queryByText("Browser connected")).toBeNull();
  });

  it.each([
    ["it is still starting", failed(null), true, undefined],
    [
      "another computer could not read it, which it doesn't name",
      MISSING,
      false,
      mockRemoteHostEntry,
    ],
  ])("says it isn't checked yet when %s", async (...given) => {
    const [, start, applied, computer] = given;
    const fake = mountCommands({
      servers: [],
      start: () => start,
      applied,
      computer,
    });
    fake.render();
    await add(COMMAND);
    expect(await screen.findByText("Browser added")).toBeTruthy();
    expect(screen.getByText("Not checked yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    press("Done");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fake)).toEqual([CREATE]);
  });

  it.each([
    ["Needs a key", failed("QA_BROWSER_API_KEY must be set")],
    ["Needs sign-in", failed("You are not logged in")],
  ])("says %s, with a way back to the form", async (words, start) => {
    const fake = mountCommands({
      servers: [],
      start: () => start,
      applied: true,
    });
    fake.render();
    await add(COMMAND);
    expect(await screen.findByText("Browser added")).toBeTruthy();
    expect(screen.getByText(words)).toBeTruthy();
    press("Edit");
    expect(addressBox().value).toBe(COMMAND);
    // They were told it is added, so this Cancel leaves it.
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fake)).toEqual([CREATE]);
  });

  it.each([
    [NOT_STARTED, MISSING],
    ["Needs a key", failed("QA_BROWSER_API_KEY must be set")],
    ["Needs sign-in", row({ status: "needs_auth" })],
    ["Not checked yet", failed(null)],
  ])("names another computer that answered: %s", async (words, start) => {
    const fake = mountCommands({
      servers: [],
      start: () => start,
      applied: true,
      computer: mockRemoteHostEntry,
    });
    fake.render();
    await add(COMMAND);
    expect(
      await screen.findByText(`On Mock Remote Host · ${words}`),
    ).toBeTruthy();
  });

  it.each<[string, Partial<CommandOptions>]>([
    ["has no agent to ask", { agents: ["antigravity"] }],
    [
      "never answered the request",
      {
        start: () => {
          throw new Error("The connection closed.");
        },
      },
    ],
  ])("names no computer when another one %s", async (_what, options) => {
    const fake = mountCommands({
      servers: [],
      start: () => MISSING,
      applied: true,
      computer: mockRemoteHostEntry,
      ...options,
    });
    fake.render();
    await add(COMMAND);
    expect(await screen.findByText("Not checked yet")).toBeTruthy();
  });
});

it("goes on with the other pasted server only after the first was corrected", async () => {
  const fake = mountCommands({
    servers: [],
    start: () => failed("API key required"),
    applied: true,
  });
  let created = 0;
  const { create, patch } = fake;
  fake.create = (body) => {
    created += 1;
    return created === 1 ? create(body) : patch(body, SAVED_ID);
  };
  fake.render();
  await openForm();
  paste(
    JSON.stringify({
      mcpServers: {
        one: { command: "npx", args: ["one"] },
        two: { command: "npx", args: ["two"] },
      },
    }),
  );
  await screen.findByText("2 servers found");
  press("Add");
  await screen.findByText("Needs a key");
  press("Edit");
  expect(screen.queryByText("2 servers found")).toBeNull();
  press("Add");
  fireEvent.click(await screen.findByRole("button", { name: /^Add .+ too$/u }));
  press("Add");
  await screen.findByText("Needs a key");
  expect(screen.queryByRole("button", { name: /^Add .+ too$/u })).toBeNull();
  expect(sent(fake)).toEqual([CREATE, PATCH_NEW, CREATE]);
  expect(fake.servers.map(({ args }) => args)).toEqual([["one"], ["two"]]);
});

describe("Editing a command", () => {
  it("gets its old version back by Cancel after the new one couldn't start", async () => {
    const fake = mountCommands({
      servers: [saved()],
      start: () => MISSING,
      applied: true,
    });
    fake.render();
    await edit("npx-qa-missing --port 1");
    expect(await screen.findByText(NOT_STARTED)).toBeTruthy();
    press("Save");
    await waitFor(() => expect(sent(fake)).toEqual([PATCH_SAVED, PATCH_SAVED]));
    await screen.findByText(NOT_STARTED);
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(sent(fake)).toHaveLength(3));
    expect(fake.saves()[2]?.body).toMatchObject({
      name: "Browser",
      command: "npx",
      args: ["-y", "browser"],
      item: { revision: 6 },
    });
  });

  it("keeps somebody else's repair when Cancel comes after it", async () => {
    const fake = mountCommands({
      servers: [saved()],
      start: () => MISSING,
      applied: true,
    });
    fake.render();
    await edit("npx-qa-missing");
    await screen.findByText(NOT_STARTED);
    fake.servers.splice(0, 1, {
      ...saved(),
      command: "repaired",
      item: { key: "Browser", revision: 9, toolToggles: {}, offFor: [] },
    });
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settledAnswers(fake);
    expect(sent(fake)).toEqual([PATCH_SAVED]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("offers none of the other servers of a paste once it is saved", async () => {
    const fake = mountCommands({
      servers: [saved()],
      start: () => failed("API key required"),
      applied: true,
    });
    fake.render();
    await pressRowMenu("Browser", "Edit");
    await screen.findByRole("textbox", { name: "Name" });
    paste(
      JSON.stringify({
        mcpServers: {
          one: { command: "npx", args: ["one"] },
          two: { command: "npx", args: ["two"] },
        },
      }),
    );
    await screen.findByText("2 servers found");
    press("Save");
    await screen.findByText("Needs a key");
    expect(screen.queryByRole("button", { name: /^Add .+ too$/u })).toBeNull();
    press("Edit");
    expect(screen.queryByText("2 servers found")).toBeNull();
    press("Save");
    await screen.findByText("Needs a key");
    expect(sent(fake)).toEqual([PATCH_SAVED, PATCH_SAVED]);
  });

  it("starts nothing when only the name changed", async () => {
    const fake = mountCommands({
      servers: [saved()],
      start: () => MISSING,
      applied: true,
    });
    fake.render();
    await pressRowMenu("Browser", "Edit");
    type(await screen.findByRole("textbox", { name: "Name" }), "My browser");
    press("Save");
    expect(await screen.findByText("My browser saved")).toBeTruthy();
    press("Done");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fake)).toEqual([PATCH_SAVED]);
  });
});
