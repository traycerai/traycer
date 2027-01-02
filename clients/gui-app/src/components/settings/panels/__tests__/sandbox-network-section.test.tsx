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
import { ConfigurationSourceBoundary } from "@/components/settings/environment/configuration-source-boundary";
import { SandboxNetworkSection } from "@/components/settings/panels/sandbox-network-section";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";

const rulesPath = (environmentId: string): string =>
  `/api/v3/environments/${environmentId}/egress-policy`;
const REFUSE_QUESTION = "Refuse connections to every host?";
const CHANGED_MEANWHILE =
  "These rules changed while you were editing. Saving replaces that change.";
const READ_FAILED = "Couldn't read these rules.";
const READ_AGAIN_FAILED =
  "Couldn't read these rules again. They may have changed.";
const REPLACED_ANOTHER =
  "Saved, but this replaced a change made just before yours.";
const CHANGED_AGAIN =
  "Your rules were saved, then changed again. These are the newer rules.";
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
  /** Holds the answers to writes the service has already taken. */
  answersHeld: Promise<void> = Promise.resolve();
  readsHeld: Promise<void> = Promise.resolve();
  /** Somebody else's rules, saved as the next write reaches the service. */
  meanwhile: NetworkRules | null = null;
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

  holdAnswers(): () => void {
    const held = Promise.withResolvers<void>();
    this.answersHeld = held.promise;
    return () => held.resolve();
  }

  holdReads(): () => void {
    const held = Promise.withResolvers<void>();
    this.readsHeld = held.promise;
    return () => held.resolve();
  }

  private answer() {
    return json(200, { policy: this.rules, policyRevision: this.revision });
  }

  install(harness: TeamPageHarness, environmentId: string): void {
    const path = rulesPath(environmentId);
    harness.cloudResponses.set(`GET ${path}`, async (request) => {
      this.reads.push(new URL(request.url).search);
      await this.readsHeld;
      if (this.readStatus !== 200)
        return json(this.readStatus, { code: "server_error" });
      if (this.readBody !== null) return json(200, this.readBody);
      return this.answer();
    });
    harness.cloudResponses.set(`PUT ${path}`, async (request) => {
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
      if (this.meanwhile !== null) this.changedByAnother(this.meanwhile);
      if (this.lost !== "unsaved") this.changedByAnother(rules);
      if (this.lost !== null) throw new Error("The transport did not answer.");
      // The answer carries the rules as they were taken, however late it is.
      const answer = this.answer();
      await this.answersHeld;
      return answer;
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
  /** Takes the section off the screen; the sign-in and the reads stay. */
  readonly leave: () => void;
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
  args.server.install(harness, "env-a");
  const section = (shown: boolean) => (
    <SandboxNetworkSection configuration={args.configuration} shown={shown} />
  );
  const view = render(section(args.shown), { wrapper: harness.Wrapper });
  return {
    harness,
    server: args.server,
    show: (shown) => view.rerender(section(shown)),
    leave: () => view.rerender(null),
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

/** The section, taken off the screen and put back. */
async function comeBack(mounted: Mounted): Promise<void> {
  mounted.leave();
  expect(screen.queryByRole("textbox")).toBeNull();
  mounted.show(true);
  await screen.findByRole("textbox", { name: "Allowed hosts" });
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

/** A Viewer's page over a team of `people`, once every read has answered. */
async function openAsViewerAmong(
  people: readonly {
    readonly name: string | null;
    readonly role: Exclude<Role, "owner">;
  }[],
): Promise<void> {
  const harness = mountSignedInTeamPage(poolSource("viewer"), {
    "environment.list": () => ({ environments: [teamRow("viewer")] }),
    "environment.members": () => ({
      ...MEMBERS,
      members: people.map((person, index) => ({
        ...MEMBERS.members[0],
        userId: `u-${index}`,
        displayName: person.name,
        effectiveRole: person.role,
      })),
    }),
  });
  new RulesServer().install(harness, "env-a");
  render(<SandboxNetworkSection configuration={TEAM} shown />, {
    wrapper: harness.Wrapper,
  });
  await screen.findByText("Connections allowed");
  // Until the roster answers, nobody is named whoever is in it.
  await waitFor(() =>
    expect(harness.paramsOf("environment.members")).not.toEqual([]),
  );
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
}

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

  it.each([
    {
      team: "whose only admin has no name",
      people: [{ name: null, role: "admin" as const }],
      line: "Editors and admins can change these rules.",
    },
    {
      team: "with one named and one nameless person",
      people: [
        { name: null, role: "admin" as const },
        { name: "Lin", role: "editor" as const },
      ],
      line: "Lin can change these rules.",
    },
  ])("names nobody by a stand-in in a team $team", async ({ people, line }) => {
    await openAsViewerAmong(people);

    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByText(/\bMember\b.*can change/)).toBeNull();
  });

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

  it("keeps newer rules when a save's answer arrives late", async () => {
    const server = new RulesServer();
    const release = server.holdAnswers();
    await openForm(server);
    typeHosts("mine.example.com");
    fireEvent.click(saveButton());
    await waitFor(() => expect(server.revision).toBe(4));
    server.changedByAnother({ mode: "warn", allow: ["theirs.example.com"] });
    lookAgain();
    expect(await screen.findByText(CHANGED_MEANWHILE)).toBeTruthy();

    release();

    expect(await screen.findByText(CHANGED_AGAIN)).toBeTruthy();
    expect(hosts()).toHaveProperty("value", "theirs.example.com");
    expect(screen.queryByText("Saved")).toBeNull();
    expect(saveButton()).toHaveProperty("disabled", true);
  });

  it("says a save replaced a change that landed just before it", async () => {
    const server = new RulesServer();
    server.meanwhile = { mode: "warn", allow: ["theirs.example.com"] };
    await openForm(server);
    typeHosts("mine.example.com");

    fireEvent.click(saveButton());

    expect(await screen.findByText(REPLACED_ANOTHER)).toBeTruthy();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(hosts()).toHaveProperty("value", "mine.example.com");
  });

  it("keeps a line deleted after a lost save that a read confirmed", async () => {
    const server = new RulesServer();
    server.lost = "saved";
    await openForm(server);
    typeHosts("api.example.com\nmine.example.com");
    fireEvent.click(saveButton());
    expect(await screen.findByText("Saved")).toBeTruthy();
    server.lost = null;

    typeHosts("api.example.com\nmine.example.com\nmore.example.com");
    expect(screen.queryByText(CHANGED_MEANWHILE)).toBeNull();
    expect(saveButton()).toHaveProperty("disabled", false);

    typeHosts("api.example.com");

    expect(hosts()).toHaveProperty("value", "api.example.com");
    expect(screen.queryByText(CHANGED_MEANWHILE)).toBeNull();
    expect(saveButton()).toHaveProperty("disabled", false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(server.writes).toHaveLength(2));
    expect(server.writes[1]).toEqual(INITIAL);
    expect(await screen.findByText("Saved")).toBeTruthy();
  });

  it("keeps a line typed before the read that confirms a lost save", async () => {
    const server = new RulesServer();
    server.lost = "saved";
    const releaseWrite = server.holdWrites();
    const mounted = await openForm(server);
    typeHosts("mine.example.com");
    fireEvent.click(saveButton());
    await waitFor(() => expect(server.writes).toHaveLength(1));
    const releaseRead = server.holdReads();
    const readsBefore = server.reads.length;
    releaseWrite();
    await waitFor(() =>
      expect(server.reads.length).toBeGreaterThan(readsBefore),
    );
    typeHosts("mine.example.com\nmore.example.com");

    releaseRead();
    await waitFor(() =>
      expect(mounted.harness.queryClient.isFetching()).toBe(0),
    );
    typeHosts("mine.example.com\nlast.example.com");

    expect(hosts()).toHaveProperty(
      "value",
      "mine.example.com\nlast.example.com",
    );
    expect(screen.queryByText(CHANGED_MEANWHILE)).toBeNull();
    expect(saveButton()).toHaveProperty("disabled", false);
  });

  it("keeps typed rules when the section is left and shown again, until they are saved", async () => {
    const mounted = await openForm(new RulesServer());
    fireEvent.click(choice("Refuse connections"));
    typeHosts("typed.example.com");

    await comeBack(mounted);

    expect(hosts()).toHaveProperty("value", "typed.example.com");
    expect(choice("Refuse connections").getAttribute("aria-checked")).toBe(
      "true",
    );

    fireEvent.click(saveButton());
    expect(await screen.findByText("Saved")).toBeTruthy();
    mounted.server.changedByAnother(INITIAL);
    await comeBack(mounted);

    await waitFor(() =>
      expect(hosts()).toHaveProperty("value", "api.example.com"),
    );
    expect(saveButton()).toHaveProperty("disabled", true);
  });

  it("drops typed rules once the newer ones are asked for", async () => {
    const mounted = await openForm(new RulesServer());
    typeHosts("mine.example.com");
    mounted.server.changedByAnother({
      mode: "warn",
      allow: ["theirs.example.com"],
    });
    fireEvent.click(saveButton());
    await screen.findByText(CHANGED_MEANWHILE);
    await comeBack(mounted);
    expect(hosts()).toHaveProperty("value", "mine.example.com");

    fireEvent.click(
      screen.getByRole("button", { name: "Use the newer rules" }),
    );
    await comeBack(mounted);

    expect(hosts()).toHaveProperty("value", "theirs.example.com");
    expect(screen.queryByText(CHANGED_MEANWHILE)).toBeNull();
  });

  it.each([
    {
      change: "signing out and in again",
      away: {
        status: "signed-out" as const,
        contextMetadata: {
          userId: TEAM_TEST_VIEWER,
          username: TEAM_TEST_VIEWER,
        },
      },
    },
    {
      change: "another person signing in",
      away: {
        status: "signed-in" as const,
        contextMetadata: { userId: "someone-else", username: "someone-else" },
      },
    },
  ])("drops typed rules on $change", async ({ away }) => {
    const mounted = await openForm(new RulesServer());
    typeHosts("typed.example.com");
    await comeBack(mounted);
    expect(hosts()).toHaveProperty("value", "typed.example.com");
    mounted.leave();
    const { status, contextMetadata } = useAuthStore.getState();

    act(() => useAuthStore.setState(away));
    act(() => useAuthStore.setState({ status, contextMetadata }));
    mounted.show(true);

    await waitFor(() =>
      expect(hosts()).toHaveProperty("value", "api.example.com"),
    );
    expect(saveButton()).toHaveProperty("disabled", true);
  });

  it("does not show one environment's typed rules for another", async () => {
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      "environment.list": () => ({
        environments: [
          teamRow("editor"),
          {
            ...teamRow("editor"),
            environmentId: "env-b",
            ownerId: "team-b",
            roomId: "room-b",
            label: "Globex",
          },
        ],
      }),
      "environment.members": () => MEMBERS,
    });
    new RulesServer().install(harness, "env-a");
    new RulesServer().install(harness, "env-b");
    const section = (configuration: SandboxPageConfiguration) => (
      <SandboxNetworkSection configuration={configuration} shown />
    );
    const view = render(section(TEAM), { wrapper: harness.Wrapper });
    await screen.findByRole("textbox", { name: "Allowed hosts" });
    typeHosts("typed.example.com");

    view.rerender(
      section({
        kind: "team",
        teamId: "team-b",
        teamName: "Globex",
        environmentId: "env-b",
      }),
    );

    await waitFor(() =>
      expect(hosts()).toHaveProperty("value", "api.example.com"),
    );
    view.rerender(section(TEAM));
    await waitFor(() =>
      expect(hosts()).toHaveProperty("value", "typed.example.com"),
    );
  });

  it("keeps typed rules while the environments are read again for new teams", async () => {
    let rows = [teamRow("editor")];
    let listHeld: Promise<void> = Promise.resolve();
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      "environment.list": async () => {
        await listHeld;
        return { environments: rows };
      },
      "environment.members": () => MEMBERS,
    });
    new RulesServer().install(harness, "env-a");
    render(
      <ConfigurationSourceBoundary
        target={{ kind: "team", environmentId: "env-a" }}
        section={null}
      >
        <SandboxNetworkSection configuration={TEAM} shown />
      </ConfigurationSourceBoundary>,
      { wrapper: harness.Wrapper },
    );
    await screen.findByRole("textbox", { name: "Allowed hosts" });
    typeHosts("typed.example.com");

    const held = Promise.withResolvers<void>();
    listHeld = held.promise;
    rows = [
      teamRow("editor"),
      {
        ...teamRow("editor"),
        environmentId: "env-b",
        ownerId: "team-b",
        roomId: "room-b",
        label: "Globex",
      },
    ];
    act(() =>
      useAuthStore.setState(({ shareableTeams }) => ({
        shareableTeams: [
          ...shareableTeams,
          ...shareableTeams.map((team) => ({
            ...team,
            teamId: "team-b",
            slug: "Globex",
          })),
        ],
      })),
    );
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());

    held.resolve();

    expect(
      await screen.findByRole("textbox", { name: "Allowed hosts" }),
    ).toHaveProperty("value", "typed.example.com");
  });

  it("keeps Save off when the section comes back while its save is under way", async () => {
    const server = new RulesServer();
    const release = server.holdWrites();
    const mounted = await openForm(server);
    typeHosts("mine.example.com");
    fireEvent.click(saveButton());
    await waitFor(() => expect(server.writes).toHaveLength(1));

    await comeBack(mounted);

    expect(hosts()).toHaveProperty("value", "mine.example.com");
    expect(saveButton()).toHaveProperty("disabled", true);

    release();

    await waitFor(() =>
      expect(mounted.harness.queryClient.isMutating()).toBe(0),
    );
    server.changedByAnother({ mode: "warn", allow: ["later.example.com"] });
    await comeBack(mounted);
    await waitFor(() =>
      expect(hosts()).toHaveProperty("value", "later.example.com"),
    );
    expect(screen.queryByText(CHANGED_MEANWHILE)).toBeNull();
    expect(saveButton()).toHaveProperty("disabled", true);
  });

  it("offers Discard once something is typed, and puts the saved rules back", async () => {
    const mounted = await openForm(new RulesServer());
    const discard = (): HTMLElement | null =>
      screen.queryByRole("button", { name: "Discard" });
    expect(discard()).toBeNull();

    fireEvent.click(choice("Refuse connections"));
    typeHosts("typed.example.com");
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(hosts()).toHaveProperty("value", "api.example.com");
    expect(choice("Allow connections").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(saveButton()).toHaveProperty("disabled", true);
    expect(discard()).toBeNull();

    await comeBack(mounted);

    expect(hosts()).toHaveProperty("value", "api.example.com");
    expect(discard()).toBeNull();
    expect(mounted.server.writes).toEqual([]);
  });

  it("offers only the newer rules, not Discard, once they change under what is typed", async () => {
    const { server } = await openForm(new RulesServer());
    typeHosts("mine.example.com");
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();

    server.changedByAnother({ mode: "warn", allow: ["theirs.example.com"] });
    lookAgain();

    expect(
      await screen.findByRole("button", { name: "Use the newer rules" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
  });

  it("turns Discard off while a save is under way", async () => {
    const server = new RulesServer();
    const release = server.holdWrites();
    await openForm(server);
    typeHosts("mine.example.com");

    fireEvent.click(saveButton());
    await waitFor(() => expect(server.writes).toHaveLength(1));

    expect(screen.getByRole("button", { name: "Discard" })).toHaveProperty(
      "disabled",
      true,
    );
    release();
    expect(await screen.findByText("Saved")).toBeTruthy();
  });
});
