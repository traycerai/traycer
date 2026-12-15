import "../../../../../__tests__/test-browser-apis";
import { Toaster } from "sonner";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import {
  mountTeamPage,
  poolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { teamEnvironments } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  SkillStoreShell,
  answered,
  deletedSkill,
  historyVersion,
  listedSkill,
  minutesAgo,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

const ENVIRONMENT_ID = "env-a";
const USER_ID = "user-me";
const RELEASE = "app-v1";
const FILED_BY_TRAYCER = { person: null, bot: null, traycer: true } as const;
const SHIPPED = [
  { name: "traycer-new", description: "The current shipped instructions." },
  { name: "traycer-changed", description: "Shipped before it was changed." },
  { name: "traycer-removed", description: "No longer shipped by this app." },
];
function builtInFiles(name: string) {
  return [
    {
      path: "SKILL.md",
      content: btoa(
        `---\nname: ${name}\ndescription: Instructions for ${name}.\n---\nShipped copy.\n`,
      ),
    },
    {
      path: "guide.txt",
      content: btoa(`Detailed built-in guide for ${name}.\n`),
    },
  ];
}

vi.mock("@/hooks/environment/team/use-team-viewing-host", () => ({
  useTeamViewingHost: () => ({
    viewingHost: { hostId: "host-a" },
    client: {},
  }),
}));

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: ({
    method,
    params,
  }: {
    readonly method: string;
    readonly params?: { readonly name?: string };
  }) => {
    if (method === "environment.builtInSkills.list") {
      const data = { outcome: "listed", release: RELEASE, skills: SHIPPED };
      return { data, isError: false, refetch: () => Promise.resolve({ data }) };
    }
    if (
      method === "environment.builtInSkills.read" &&
      params?.name === "traycer-pending"
    ) {
      const data = { outcome: "not_found" };
      return { data, isError: false, refetch: () => Promise.resolve({ data }) };
    }
    const data = {
      outcome: "read",
      release: RELEASE,
      files: builtInFiles(params?.name ?? "traycer-new"),
    };
    return { data, isError: false, refetch: () => Promise.resolve({ data }) };
  },
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    return { ...actual, usePersonalHostScope: () => ({ hosts: [] }) };
  },
);

afterEach(unmountSkillsPage);

function changedSkill(fields: Partial<ListedSkill> | undefined): ListedSkill {
  return listedSkill({
    skillId: "copy-changed",
    builtIn: { name: "traycer-changed", settled: "settled-v1" },
    shared: "copy-v2",
    inUse: {
      version: "copy-v2",
      name: "traycer-changed",
      description: "Changed copy description.",
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(20),
      usedInstead: null,
    },
    ...fields,
  });
}

function shellWith(...skills: ListedSkill[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  shell.addVersion(
    "copy-v2",
    { "SKILL.md": "Changed copy.\n" },
    { name: "traycer-changed" },
  );
  shell.addVersion(
    "settled-v1",
    { "SKILL.md": "Settled copy.\n" },
    { name: "traycer-changed" },
  );
  for (const skill of skills) {
    for (const change of skill.waiting) {
      shell.addVersion(
        change.version,
        { "SKILL.md": "Waiting proposal.\n" },
        { name: change.name },
      );
    }
  }
  return shell;
}

function deletedBuiltIn(fields: {
  readonly skillId: string;
  readonly name: string;
}) {
  return { ...deletedSkill(fields), builtIn: true };
}

function setAdoptedCopy(
  shell: SkillStoreShell,
  adopted: {
    readonly name: string;
    readonly skillId: string;
    readonly version: string;
    readonly waiting: ListedSkill["waiting"];
    readonly frozen: boolean;
  },
): void {
  shell.skills = [
    listedSkill({
      skillId: adopted.skillId,
      builtIn: { name: adopted.name, settled: adopted.version },
      shared: adopted.version,
      frozen: adopted.frozen,
      inUse: null,
      waiting: adopted.waiting,
    }),
  ];
}

function mountBuiltInPage(
  shell: SkillStoreShell,
  reviewer: boolean,
  role: "owner" | "admin" | "editor" | "viewer",
): TeamPageHarness {
  const originalRequest = shell.request;
  shell.request = async (route, body): Promise<SkillsRequestResult> => {
    const result = await originalRequest(route, body);
    if (route !== "list" || result.kind !== "answered" || result.text === null)
      return result;
    return {
      kind: "answered",
      status: result.status,
      text: JSON.stringify({ skills: shell.skills, reviewer }),
    };
  };
  const harness = mountTeamPage(poolSource(role), {
    "environment.list": () => teamEnvironments,
    "environment.builtInSkills.list": () => ({
      outcome: "listed",
      release: RELEASE,
      skills: SHIPPED,
    }),
    "environment.builtInSkills.read": ({ name }) =>
      name === "missing"
        ? { outcome: "not_found" }
        : { outcome: "read", release: RELEASE, files: builtInFiles(name) },
  });
  shell.environmentId = ENVIRONMENT_ID;
  vi.spyOn(harness.auth, "skillsRequest").mockImplementation(shell.request);
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER_ID, userName: "Me", email: "me@example.test" },
    contextMetadata: { userId: USER_ID, username: "me" },
  });
  render(
    <harness.Wrapper>
      <SkillsSettingsPage environmentId={ENVIRONMENT_ID} />
      <Toaster />
    </harness.Wrapper>,
  );
  return harness;
}

async function openBuiltIn(user: UserEvent): Promise<void> {
  await user.click(await screen.findByRole("tab", { name: "Built-in" }));
}

async function openShippedSkill(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  const rows = await screen.findAllByRole("button", {
    name: new RegExp(`^${name}`),
  });
  const row = rows.at(-1);
  if (row === undefined) throw new Error(`No Built-in row for ${name}`);
  await user.click(row);
  return screen.findByRole("dialog", { name });
}

describe("the Built-in tab", () => {
  it("lists the shipped skills and joins a changed copy whose built-in is no longer shipped, while hiding one removed by its owner", async () => {
    const removedCopy = {
      ...deletedSkill({ skillId: "traycer-removed" }),
      builtIn: true,
    };
    const retiredCopy = changedSkill({
      skillId: "copy-retired",
      builtIn: { name: "traycer-retired", settled: "settled-old" },
      inUse: {
        version: "retired-v1",
        name: "traycer-retired",
        description: "A retired shipped copy.",
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(20),
        usedInstead: null,
      },
    });
    const followingOnly = listedSkill({
      skillId: "copy-following",
      builtIn: { name: "traycer-following-only", settled: "old-marker" },
      inUse: null,
      waiting: [],
    });
    const pendingCopy = listedSkill({
      skillId: "copy-pending",
      builtIn: { name: "traycer-pending", settled: "marker-v1" },
      shared: "pending-v1",
      inUse: null,
      waiting: [
        waitingChange({
          version: "pending-v1",
          name: "traycer-pending",
          by: FILED_BY_TRAYCER,
        }),
      ],
    });
    const shell = shellWith(
      changedSkill(undefined),
      retiredCopy,
      followingOnly,
      pendingCopy,
    );
    shell.deleted = [removedCopy];
    shell.addVersion(
      "marker-v1",
      { "SKILL.md": "Recorded Traycer marker content.\n" },
      { name: "traycer-pending" },
    );
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);

    expect(
      await screen.findByRole("button", { name: /^traycer-new/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^traycer-changed/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^traycer-retired/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^traycer-pending/ }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^traycer-following-only/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^traycer-removed/ }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: /^traycer-changed/ }).textContent,
    ).toContain("Changed copy description.");
  });

  it("shows the recorded Traycer marker when a pending copy is no longer shipped", async () => {
    const pending = listedSkill({
      skillId: "copy-pending",
      builtIn: { name: "traycer-pending", settled: "marker-v1" },
      shared: "pending-v1",
      inUse: null,
      waiting: [
        waitingChange({
          version: "pending-v1",
          name: "traycer-pending",
          by: FILED_BY_TRAYCER,
        }),
      ],
    });
    const shell = shellWith(pending);
    shell.addVersion(
      "marker-v1",
      { "SKILL.md": "Recorded Traycer marker content.\n" },
      { name: "traycer-pending" },
    );
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);

    const dialog = await openShippedSkill(user, "traycer-pending");

    expect(
      await within(dialog).findByText("Recorded Traycer marker content."),
    ).toBeTruthy();
  });

  it("filters to copies that have changed", async () => {
    const shell = shellWith(changedSkill(undefined));
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);

    await user.click(screen.getByRole("button", { name: /^Changed/ }));

    expect(
      screen.getByRole("button", { name: /^traycer-changed/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^traycer-new/ })).toBeNull();
  });

  it("opens an untouched shipped skill, shows its files, and only offers History once it has a stored copy", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.histories.set("copy-changed", [
      historyVersion({
        version: "copy-v2",
        reason: "Saved updated instructions.",
      }),
    ]);
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);

    const following = await openShippedSkill(user, "traycer-new");
    expect(within(following).getByText("Follows Traycer")).toBeTruthy();
    expect(
      within(following).getByRole("button", { name: "guide.txt" }),
    ).toBeTruthy();
    await user.click(
      within(following).getByRole("button", { name: "guide.txt" }),
    );
    expect(
      await within(following).findByText(
        "Detailed built-in guide for traycer-new.",
      ),
    ).toBeTruthy();
    expect(
      within(following).queryByRole("tab", { name: "History" }),
    ).toBeNull();
    await user.click(within(following).getByRole("button", { name: "Close" }));

    const changed = await openShippedSkill(user, "traycer-changed");
    await user.click(within(changed).getByRole("tab", { name: "History" }));
    expect(
      await within(changed).findByText("Saved updated instructions."),
    ).toBeTruthy();
    await user.hover(within(changed).getByText("Changed"));
    expect(
      await screen.findByText(
        "No longer updates with the app. Traycer's updates need approval.",
      ),
    ).toBeTruthy();
  });

  it("shows the Follows Traycer explanation", async () => {
    const shell = shellWith();
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-new");

    await user.hover(within(dialog).getByText("Follows Traycer"));

    expect(await screen.findByText("Updates with the app.")).toBeTruthy();
  });

  it("shows the Frozen action explanation", async () => {
    const shell = shellWith();
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-new");

    await user.hover(
      within(dialog).getByRole("button", {
        name: "Agents' changes need an admin's approval.",
      }),
    );

    expect(
      await screen.findByText("Agents' changes need an admin's approval."),
    ).toBeTruthy();
  });

  it("opens a waiting built-in from Needs approval in Built-in, not Skills", async () => {
    const update = waitingChange({
      version: "update-v1",
      name: "traycer-changed",
      by: FILED_BY_TRAYCER,
    });
    const shell = shellWith(changedSkill({ waiting: [update] }));
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("button", { name: "traycer-changed" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(
      screen
        .getByRole("tab", { name: "Built-in", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(within(dialog).getByText("Changed")).toBeTruthy();
  });

  it("adopts the shipped files before the first unfreeze", async () => {
    const shell = shellWith();
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "copy-new-v1",
          waiting: [],
          frozen: true,
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      shell.skills = shell.skills.map((skill) => ({ ...skill, frozen: false }));
      return answered({
        outcome: "unfrozen",
        skillId: "copy-new",
        released: [],
        stillWaiting: 0,
      });
    };
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-new");

    await user.click(within(dialog).getByRole("switch", { name: "Frozen" }));

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "freeze",
      ]);
    });
    expect(shell.writes()[0]).toMatchObject({
      release: RELEASE,
      files: [{ path: "SKILL.md" }, { path: "guide.txt" }],
    });
    expect(shell.writes()[1]).toMatchObject({
      skillId: "copy-new",
      frozen: false,
      reason: "Unfrozen",
    });
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("switch", { name: "Frozen" })
          .getAttribute("aria-checked"),
      ).toBe("false");
    });
  });

  it("adopts before the first removal, removes the built-in copy, and leaves subsequent updates out of Built-in", async () => {
    const shell = shellWith();
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "copy-new-v1",
          waiting: [],
          frozen: true,
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      shell.skills = [];
      shell.deleted = [
        deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" }),
      ];
      return answered({
        outcome: "live_here",
        skillId: "copy-new",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });

    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "delete",
      ]);
    });
    expect(shell.writes()[1]).toMatchObject({
      skillId: "copy-new",
      base: "copy-new-v1",
      requireReviewer: true,
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^traycer-new/ })).toBeNull(),
    );
  });

  it("does not remove a built-in if a waiting change appears while its first adoption settles", async () => {
    const shell = shellWith();
    const change = waitingChange({
      version: "new-waiting",
      name: "traycer-new",
    });
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "copy-new-v1",
          waiting: [change],
          frozen: true,
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      return answered({
        outcome: "live_here",
        skillId: "copy-new",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });
    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );

    expect(
      await screen.findByText("This changed while you were looking."),
    ).toBeTruthy();
    expect(shell.writes().map((operation) => operation.kind)).toEqual([
      "adopt",
    ]);
  });

  it("keeps a newly opened skill open when a closed first-action removal finishes", async () => {
    const shell = shellWith();
    const removal = waitingChange({
      version: "remove-v1",
      name: "traycer-new",
      gone: true,
    });
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-new",
          skillId: "copy-new",
          version: "copy-new-v1",
          waiting: [],
          frozen: true,
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "copy-new-v1",
        });
      }
      shell.skills = [
        listedSkill({
          skillId: "copy-new",
          builtIn: { name: "traycer-new", settled: "copy-new-v1" },
          shared: "copy-new-v1",
          inUse: null,
          waiting: [removal],
        }),
      ];
      return answered({
        outcome: "waiting",
        skillId: "copy-new",
        version: "remove-v1",
      });
    };
    const releaseWrite = shell.hold("write");
    mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const firstDialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(firstDialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));

    await user.click(
      within(firstDialog).getByRole("button", { name: "Close" }),
    );
    const nextDialog = await openShippedSkill(user, "traycer-changed");
    releaseWrite();

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "delete",
      ]);
    });
    expect(screen.getByRole("dialog", { name: "traycer-changed" })).toBe(
      nextDialog,
    );
  });

  it("resets a changed copy to its settled marker and removes it only after a separate choice", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.addVersion(
      "restored-v1",
      { "SKILL.md": "Settled copy.\n" },
      { name: "traycer-changed" },
    );
    shell.onWrite = (operation) => {
      if (operation.kind === "restore") {
        shell.skills = [
          listedSkill({
            skillId: "copy-changed",
            builtIn: { name: "traycer-changed", settled: "settled-v1" },
            shared: "restored-v1",
            inUse: null,
            waiting: [],
          }),
        ];
        return answered({
          outcome: "live",
          skillId: "copy-changed",
          version: "restored-v1",
        });
      }
      if (operation.kind === "adopt") {
        setAdoptedCopy(shell, {
          name: "traycer-changed",
          skillId: "copy-changed",
          version: "adopted-v1",
          waiting: [],
          frozen: true,
        });
        return answered({
          outcome: "adopted",
          skillId: "copy-changed",
          version: "adopted-v1",
        });
      }
      shell.skills = [];
      shell.deleted = [
        deletedBuiltIn({ skillId: "copy-changed", name: "traycer-changed" }),
      ];
      return answered({
        outcome: "live",
        skillId: "copy-changed",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-changed");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Reset" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Reset traycer-changed?",
    });

    await user.click(
      within(confirmation).getByRole("button", { name: "Reset" }),
    );

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "restore",
          skillId: "copy-changed",
          base: "copy-v2",
          version: "settled-v1",
          reason: "Restored",
          requireReviewer: true,
        },
      ]);
    });
    const followsLabel = await screen.findByText("Follows Traycer");
    const followingDialog = followsLabel.closest('[role="dialog"]');
    if (!(followingDialog instanceof HTMLElement))
      throw new Error("Following copy dialog did not open");

    await user.click(
      within(followingDialog).getByRole("button", { name: "More" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const removal = await screen.findByRole("dialog", {
      name: "Remove traycer-changed?",
    });
    await user.click(within(removal).getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(
        shell
          .writes()
          .slice(1)
          .map((operation) => operation.kind),
      ).toEqual(["adopt", "delete"]);
    });
    expect(shell.writes()[1]).toMatchObject({ release: RELEASE });
    expect(shell.writes()[2]).toMatchObject({
      kind: "delete",
      skillId: "copy-changed",
      base: "adopted-v1",
      reason: "Removed",
      requireReviewer: true,
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^traycer-changed/ }),
      ).toBeNull(),
    );
  });

  it("lets a member remove a changed built-in without a reviewer-only control and queues that removal", async () => {
    const shell = shellWith(changedSkill({ reviewer: false, frozen: true }));
    const removal = waitingChange({
      version: "gone-v1",
      name: "traycer-changed",
      gone: true,
    });
    shell.onWrite = () => {
      shell.skills = [
        changedSkill({
          reviewer: false,
          frozen: true,
          shared: "copy-v2",
          waiting: [removal],
        }),
      ];
      return answered({
        outcome: "waiting",
        skillId: "copy-changed",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-changed");

    expect(within(dialog).queryByRole("switch", { name: "Frozen" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "delete",
          skillId: "copy-changed",
          base: "copy-v2",
          reason: "Removed",
        },
      ]);
    });
    expect(await screen.findByText("Sent for approval")).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "traycer-changed" }),
      ).toBeNull(),
    );
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(
      within(strip).getByRole("button", { name: "traycer-changed" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /traycer-changed.*Changed copy description\./,
      }),
    ).toBeTruthy();
  });

  it("uses a member's newer in-use copy as the Delete base", async () => {
    const shell = shellWith(
      changedSkill({
        reviewer: false,
        frozen: false,
        shared: "shared-v1",
      }),
    );
    shell.onWrite = () => {
      shell.skills = [];
      shell.deleted = [
        deletedBuiltIn({ skillId: "copy-changed", name: "traycer-changed" }),
      ];
      return answered({
        outcome: "live_here",
        skillId: "copy-changed",
        version: "gone-v1",
      });
    };
    mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-changed");

    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "delete",
          skillId: "copy-changed",
          base: "copy-v2",
          reason: "Removed",
        },
      ]);
    });
  });

  it("closes a reviewer's open removal confirmation when reviewer access is lost", async () => {
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-changed");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    expect(
      await screen.findByRole("dialog", { name: "Remove traycer-changed?" }),
    ).toBeTruthy();

    shell.skills = [changedSkill({ reviewer: false })];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(USER_ID, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Remove traycer-changed?" }),
      ).toBeNull();
    });
    expect(shell.writes()).toEqual([]);
  });

  it("closes a following-copy removal confirmation when a waiting change appears", async () => {
    const shell = shellWith();
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-new");
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await screen.findByRole("dialog", { name: "Remove traycer-new?" });

    shell.skills = [
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "copy-new-v1" },
        shared: "copy-new-v1",
        inUse: null,
        waiting: [
          waitingChange({ version: "new-waiting", name: "traycer-new" }),
        ],
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(USER_ID, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
      ).toBeNull();
    });
    expect(shell.writes()).toEqual([]);
  });

  it("keeps remove and reset unavailable while a change waits", async () => {
    const shell = shellWith(
      changedSkill({
        waiting: [waitingChange({ version: "w1", name: "traycer-changed" })],
      }),
    );
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-changed");

    expect(within(dialog).queryByRole("button", { name: "More" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Review" })).toBeTruthy();
  });
});
