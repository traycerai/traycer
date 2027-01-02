import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { NetworkRules } from "@traycer-clients/shared/environment/configuration-network-rules";
import type {
  EnvironmentDescriptorV11,
  EnvironmentMembersResponseV12,
} from "@traycer/protocol/host/environment/contracts";
import { json } from "@/components/settings/environment/__tests__/environment-connectors-github-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SandboxNetworkSection } from "@/components/settings/panels/sandbox-network-section";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";

const RULES_PATH = "/api/v3/environments/env-a/egress-policy";
const REFUSE_QUESTION = "Refuse connections to every host?";
const CHANGED_MEANWHILE =
  "These rules changed while you were editing. Saving replaces that change.";
const READ_FAILED = "Couldn't read these rules.";
const READ_AGAIN_FAILED =
  "Couldn't read these rules again. They may have changed.";
const UNCONFIRMED = "Couldn't confirm that these rules were saved. Try again.";

type Role = "owner" | "admin" | "editor" | "viewer";

const sentRules = z.object({
  mode: z.enum(["warn", "enforce"]),
  allow: z.array(z.string()),
});

const INITIAL: NetworkRules = { mode: "warn", allow: ["api.example.com"] };

/** The service: the rules it holds and their revision. */
class RulesServer {
  rules: NetworkRules = INITIAL;
  revision = 3;
  /** Answers reads in place of the rules. */
  readStatus = 200;
  readBody: unknown = null;
  /** Answers the next writes in place of taking them. */
  writeStatus = 200;
  /** Lines the service refuses as not a host or an address range. */
  wrongLines: readonly string[] = [];
  tooLong = false;
  /** The write's answer is lost, after the rules were taken or without. */
  lost: "saved" | "unsaved" | null = null;
  held: Promise<void> = Promise.resolve();
  readonly reads: string[] = [];
  readonly writes: NetworkRules[] = [];

  changedByAnother(rules: NetworkRules): void {
    this.rules = rules;
    this.revision += 1;
  }

  holdWrites(): () => void {
    const held = Promise.withResolvers<void>();
    this.held = held.promise;
    return () => held.resolve();
  }

  private answer() {
    return json(200, { policy: this.rules, policyRevision: this.revision });
  }

  install(harness: TeamPageHarness): void {
    harness.cloudResponses.set(`GET ${RULES_PATH}`, (request) => {
      this.reads.push(new URL(request.url).search);
      if (this.readStatus !== 200)
        return json(this.readStatus, { code: "server_error" });
      if (this.readBody !== null) return json(200, this.readBody);
      return this.answer();
    });
    harness.cloudResponses.set(`PUT ${RULES_PATH}`, async (request) => {
      const rules = sentRules.parse(request.body);
      this.writes.push(rules);
      await this.held;
      if (this.writeStatus !== 200)
        return json(this.writeStatus, { code: "environment_action_forbidden" });
      const entries = rules.allow.filter((line) =>
        this.wrongLines.includes(line),
      );
      if (entries.length > 0 || this.tooLong)
        return json(400, { code: "egress_policy_invalid", entries });
      if (this.lost !== "unsaved") this.changedByAnother(rules);
      if (this.lost !== null) throw new Error("The transport did not answer.");
      return this.answer();
    });
  }
}

function teamRow(role: Role): EnvironmentDescriptorV11 {
  return {
    environmentId: "env-a",
    ownerKind: "organization",
    ownerId: "team-a",
    roomId: "room-a",
    label: "Acme",
    effectiveRole: role,
    kind: "team",
    hostCount: 1,
    providerHandle: "handle-a",
  };
}

const PERSONAL_ROW: EnvironmentDescriptorV11 = {
  environmentId: "env-a",
  ownerKind: "user",
  ownerId: TEAM_TEST_VIEWER,
  roomId: "room-a",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

const MEMBERS: EnvironmentMembersResponseV12 = {
  members: [
    { userId: "u-1", displayName: "Ada", effectiveRole: "admin" as const },
    { userId: "u-2", displayName: "Lin", effectiveRole: "editor" as const },
    { userId: "u-3", displayName: "Cy", effectiveRole: "viewer" as const },
  ].map((member) => ({
    ...member,
    email: null,
    avatarUrl: null,
    linkedPlan: false,
    inviteState: "accepted" as const,
    invitedAddress: null,
  })),
  nextCursor: null,
  legacyRoleNoticeSeenAt: null,
  legacyMembers: [],
};

const TEAM: SandboxPageConfiguration = {
  kind: "team",
  teamId: "team-a",
  teamName: "Acme",
  environmentId: "env-a",
};

interface Mounted {
  readonly harness: TeamPageHarness;
  readonly server: RulesServer;
  readonly show: (shown: boolean) => void;
}

function mount(args: {
  readonly configuration: SandboxPageConfiguration;
  readonly row: EnvironmentDescriptorV11;
  readonly role: Role;
  readonly server: RulesServer;
  readonly shown: boolean;
}): Mounted {
  const harness = mountSignedInTeamPage(poolSource(args.role), {
    "environment.list": () => ({ environments: [args.row] }),
    "environment.members": () => MEMBERS,
  });
  args.server.install(harness);
  const section = (shown: boolean) => (
    <SandboxNetworkSection configuration={args.configuration} shown={shown} />
  );
  const view = render(section(args.shown), { wrapper: harness.Wrapper });
  return {
    harness,
    server: args.server,
    show: (shown) => view.rerender(section(shown)),
  };
}

function mountTeam(role: Role, server: RulesServer): Mounted {
  return mount({
    configuration: TEAM,
    row: teamRow(role),
    role,
    server,
    shown: true,
  });
}

/** An editor's form, filled with what the service holds. */
async function openForm(server: RulesServer): Promise<Mounted> {
  const mounted = mountTeam("editor", server);
  await screen.findByRole("textbox", { name: "Allowed hosts" });
  return mounted;
}

const hosts = (): HTMLElement =>
  screen.getByRole("textbox", { name: "Allowed hosts" });
const choice = (name: string): HTMLElement =>
  screen.getByRole("radio", { name });
const saveButton = (): HTMLElement =>
  screen.getByRole("button", { name: "Save rules" });

function typeHosts(text: string): void {
  fireEvent.change(hosts(), { target: { value: text } });
}

/** The window is looked at again, which reads the rules in the background. */
function lookAgain(): void {
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
}

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  resetTeamPageHarness();
});

describe("<SandboxNetworkSection />", () => {
  it("reads the rules only once the tab is shown", async () => {
    const mounted = mount({
      configuration: TEAM,
      row: teamRow("editor"),
      role: "editor",
      server: new RulesServer(),
      shown: false,
    });
    await waitFor(() =>
      expect(
        mounted.harness.cloudRequests.some((request) =>
          request.url.includes("/environments/env-a/members"),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(mounted.harness.queryClient.isFetching()).toBe(0),
    );
    expect(
      mounted.harness.cloudRequests.filter((request) =>
        request.url.includes("egress-policy"),
      ),
    ).toEqual([]);

    mounted.show(true);

    expect(
      await screen.findByRole("textbox", { name: "Allowed hosts" }),
    ).toHaveProperty("value", "api.example.com");
    expect(mounted.server.reads).toEqual(["?policyTarget=1"]);
  });

  it.each([
    {
      who: "a team's Editor",
      configuration: TEAM,
      row: teamRow("editor"),
      role: "editor" as const,
      owner: "Acme's",
    },
    {
      who: "a team's Admin",
      configuration: TEAM,
      row: teamRow("admin"),
      role: "admin" as const,
      owner: "Acme's",
    },
    {
      who: "the owner of Personal",
      configuration: { kind: "personal" as const },
      row: PERSONAL_ROW,
      role: "owner" as const,
      owner: "your Personal",
    },
  ])(
    "gives $who the form, and says whose sandboxes the rules are for",
    async ({ configuration, row, role, owner }) => {
      mount({
        configuration,
        row,
        role,
        server: new RulesServer(),
        shown: true,
      });

      expect(
        await screen.findByRole("textbox", { name: "Allowed hosts" }),
      ).toHaveProperty("value", "api.example.com");
      expect(choice("Allow connections").getAttribute("aria-checked")).toBe(
        "true",
      );
      expect(saveButton()).toHaveProperty("disabled", true);
      expect(
        screen.getByText(
          `Which hosts ${owner} sandboxes can connect to. A change also applies to sandboxes that are already running.`,
        ),
      ).toBeTruthy();
    },
  );

  it.each([
    {
      allow: ["api.example.com", "*.example.org"],
      listed: "api.example.com\n*.example.org",
    },
    { allow: [], listed: "None" },
  ])(
    "shows a Viewer the rules as text, allowed hosts '$listed', and who can change them",
    async ({ allow, listed }) => {
      const server = new RulesServer();
      server.rules = { mode: "enforce", allow };
      mountTeam("viewer", server);

      expect(
        await screen.findByText("Ada, Lin can change these rules."),
      ).toBeTruthy();
      expect(await screen.findByText("Connections refused")).toBeTruthy();
      const region = screen.getByRole("region", { name: "Network rules" });
      expect(
        within(region)
          .getAllByRole("definition")
          .map((entry) => entry.textContent),
      ).toContain(listed);
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("radio")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save rules" })).toBeNull();
    },
  );

  it("saves the trimmed lines and the choice, and says so until something is typed", async () => {
    const { server } = await openForm(new RulesServer());

    fireEvent.click(choice("Refuse connections"));
    typeHosts("  one.example.com \n\n   \n10.0.0.0/8\n");
    fireEvent.click(saveButton());

    expect(await screen.findByText("Saved")).toBeTruthy();
    const taken = {
      mode: "enforce",
      allow: ["one.example.com", "10.0.0.0/8"],
    };
    expect(server.writes).toEqual([taken]);
    expect(server.rules).toEqual(taken);
    expect(saveButton()).toHaveProperty("disabled", true);

    typeHosts("two.example.com");

    expect(screen.queryByText("Saved")).toBeNull();
    expect(saveButton()).toHaveProperty("disabled", false);
  });

  it("names the wrong line and keeps the text until the line is put right", async () => {
    const server = new RulesServer();
    server.wrongLines = ["not a host"];
    await openForm(server);

    typeHosts("ok.example.com\nnot a host");
    fireEvent.click(saveButton());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Not a host or an address range: not a host",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(hosts()).toHaveProperty("value", "ok.example.com\nnot a host");
    expect(hosts().getAttribute("aria-invalid")).toBe("true");
    expect(server.rules).toEqual(INITIAL);

    typeHosts("ok.example.com\nright.example.com");

    expect(screen.queryByRole("alert")).toBeNull();
    expect(hosts().getAttribute("aria-invalid")).toBe("false");
    expect(server.writes).toHaveLength(1);
  });

  it("says the list or a line is too long when the service names no line", async () => {
    const server = new RulesServer();
    server.tooLong = true;
    await openForm(server);

    typeHosts("one.example.com");
    fireEvent.click(saveButton());

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't save these rules: there are too many hosts, or one is too long.",
    );
    expect(hosts()).toHaveProperty("value", "one.example.com");
    expect(hosts().getAttribute("aria-invalid")).toBe("false");
  });

  it.each([
    { how: "the service fails", status: 500, body: null },
    {
      how: "the mode is not one the app knows",
      status: 200,
      body: { policy: { mode: "block", allow: [] }, policyRevision: 3 },
    },
  ])(
    "offers a Retry and no form when $how on the first read",
    async ({ status, body }) => {
      const server = new RulesServer();
      server.readStatus = status;
      server.readBody = body;
      mountTeam("editor", server);

      expect(await screen.findByText(READ_FAILED)).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("radio")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save rules" })).toBeNull();

      server.readStatus = 200;
      server.readBody = null;
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(
        await screen.findByRole("textbox", { name: "Allowed hosts" }),
      ).toHaveProperty("value", "api.example.com");
      expect(screen.queryByText(READ_FAILED)).toBeNull();
    },
  );

  it("keeps the form and what is typed when a later read fails", async () => {
    const { server } = await openForm(new RulesServer());
    typeHosts("typed.example.com");

    server.readStatus = 500;
    lookAgain();

    expect(await screen.findByText(READ_AGAIN_FAILED)).toBeTruthy();
    expect(hosts()).toHaveProperty("value", "typed.example.com");
    expect(saveButton()).toHaveProperty("disabled", false);
  });

  it("sends nothing when the rules changed meanwhile, and replaces them on a second Save", async () => {
    const { server } = await openForm(new RulesServer());
    typeHosts("mine.example.com");
    server.changedByAnother({ mode: "warn", allow: ["theirs.example.com"] });

    fireEvent.click(saveButton());

    expect(await screen.findByText(CHANGED_MEANWHILE)).toBeTruthy();
    expect(server.writes).toEqual([]);
    expect(hosts()).toHaveProperty("value", "mine.example.com");
    await waitFor(() => expect(saveButton()).toHaveProperty("disabled", false));

    fireEvent.click(saveButton());

    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(server.writes).toHaveLength(1);
    expect(server.rules).toEqual({
      mode: "warn",
      allow: ["mine.example.com"],
    });
    expect(screen.queryByText(CHANGED_MEANWHILE)).toBeNull();
  });

  it("shows the newer rules in place of what was typed on request", async () => {
    const { server } = await openForm(new RulesServer());
    typeHosts("mine.example.com");
    server.changedByAnother({
      mode: "enforce",
      allow: ["theirs.example.com"],
    });
    fireEvent.click(saveButton());

    fireEvent.click(
      await screen.findByRole("button", { name: "Use the newer rules" }),
    );

    expect(hosts()).toHaveProperty("value", "theirs.example.com");
    expect(choice("Refuse connections").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(saveButton()).toHaveProperty("disabled", true);
    expect(screen.queryByText(CHANGED_MEANWHILE)).toBeNull();
    expect(server.writes).toEqual([]);
  });

  it("says a background read brought a change under what is typed", async () => {
    const { server } = await openForm(new RulesServer());
    typeHosts("mine.example.com");
    server.changedByAnother({ mode: "warn", allow: ["theirs.example.com"] });

    lookAgain();

    expect(await screen.findByText(CHANGED_MEANWHILE)).toBeTruthy();
    expect(hosts()).toHaveProperty("value", "mine.example.com");
  });

  it("just shows rules a background read brought when nothing is typed", async () => {
    const { server } = await openForm(new RulesServer());
    server.changedByAnother({ mode: "warn", allow: ["theirs.example.com"] });

    lookAgain();

    await waitFor(() =>
      expect(hosts()).toHaveProperty("value", "theirs.example.com"),
    );
    expect(screen.queryByText(CHANGED_MEANWHILE)).toBeNull();
    expect(saveButton()).toHaveProperty("disabled", true);
  });

  it("asks before refusing every host, and sends only on the confirmation", async () => {
    const { server } = await openForm(new RulesServer());
    fireEvent.click(choice("Refuse connections"));
    typeHosts("");
    const readsBefore = server.reads.length;

    fireEvent.click(saveButton());
    const question = await screen.findByRole("dialog", {
      name: REFUSE_QUESTION,
    });
    fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(server.reads).toHaveLength(readsBefore);
    expect(server.writes).toEqual([]);
    expect(choice("Refuse connections").getAttribute("aria-checked")).toBe(
      "true",
    );

    fireEvent.click(saveButton());
    const again = await screen.findByRole("dialog", { name: REFUSE_QUESTION });
    expect(server.writes).toEqual([]);
    fireEvent.click(
      within(again).getByRole("button", { name: "Refuse connections" }),
    );

    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(server.writes).toEqual([{ mode: "enforce", allow: [] }]);
  });

  it("sends nothing when the read before the write fails", async () => {
    const { server } = await openForm(new RulesServer());
    typeHosts("mine.example.com");
    server.readStatus = 500;

    fireEvent.click(saveButton());

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't save these rules. Try again.",
    );
    expect(server.writes).toEqual([]);
    expect(hosts()).toHaveProperty("value", "mine.example.com");
  });

  it("says when the rules can no longer be changed", async () => {
    const server = new RulesServer();
    server.writeStatus = 403;
    await openForm(server);
    typeHosts("mine.example.com");

    fireEvent.click(saveButton());

    expect((await screen.findByRole("alert")).textContent).toBe(
      "You can no longer change these rules.",
    );
    expect(server.rules).toEqual(INITIAL);
  });

  it("says Saved when the answer was lost and a read shows the save landed", async () => {
    const server = new RulesServer();
    server.lost = "saved";
    await openForm(server);
    typeHosts("mine.example.com");

    fireEvent.click(saveButton());

    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saveButton()).toHaveProperty("disabled", true);
    expect(server.writes).toHaveLength(1);
  });

  it("says a save is unconfirmed when the answer was lost and nothing landed", async () => {
    const server = new RulesServer();
    server.lost = "unsaved";
    await openForm(server);
    typeHosts("mine.example.com");

    fireEvent.click(saveButton());

    expect((await screen.findByRole("alert")).textContent).toBe(UNCONFIRMED);
    expect(hosts()).toHaveProperty("value", "mine.example.com");
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("sends one write for two presses of Save", async () => {
    const server = new RulesServer();
    const release = server.holdWrites();
    await openForm(server);
    typeHosts("mine.example.com");

    fireEvent.click(saveButton());
    await waitFor(() => expect(server.writes).toHaveLength(1));
    const readsSent = server.reads.length;
    fireEvent.click(saveButton());
    release();

    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(server.writes).toHaveLength(1);
    expect(server.reads).toHaveLength(readsSent);
  });
});
