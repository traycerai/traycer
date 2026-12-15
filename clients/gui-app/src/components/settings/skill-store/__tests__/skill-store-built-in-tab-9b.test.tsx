import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  requireViewingHostClient,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  SkillStoreShell,
  ENVIRONMENT_ID,
  answered,
  byBot,
  deletedSkill,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPageWithHandlers,
  SIGNED_IN_USER,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

const RELEASE = "app-v1";
const VIEWING_HOST = { ...reachableHost, hostId: "mock-remote" };
const OLD_HOST = {
  ...reachableHost,
  hostId: "old-computer",
  hostLabel: "Old computer",
  enrolledByUserId: "user-me",
  lastReportedAt: Date.now(),
};
const NEW_HOST = {
  ...reachableHost,
  hostId: "new-computer",
  hostLabel: "New computer",
  enrolledByUserId: "user-me",
  lastReportedAt: Date.now(),
};
const VIEWING_SELECTION = vi.hoisted(() => ({ hostId: null as string | null }));
const originalMatchMedia = window.matchMedia.bind(window);
const FILED_BY_TRAYCER = { person: null, bot: null, traycer: true } as const;
const SHIPPED = [
  { name: "traycer-new", description: "The current shipped instructions." },
  { name: "traycer-changed", description: "Shipped before it was changed." },
  { name: "traycer-removed", description: "No longer shipped by this app." },
];
type BuiltInFile = { readonly path: string; readonly content: string };
type BuiltInMountOptions = {
  readonly hosts?: readonly (typeof VIEWING_HOST)[];
  readonly listNotServed?: boolean;
  readonly unsupportedHostId?: string;
  readonly failRead?: { enabled: boolean };
  readonly readFiles?: (name: string) => BuiltInFile[];
};

function builtInFiles(name: string): BuiltInFile[] {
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

function setNarrowViewport(): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query === "(width < 768px)" || originalMatchMedia(query).matches,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    VIEWING_SELECTION.hostId = hostId;
    return hostId === null ? null : requireViewingHostClient();
  },
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
  VIEWING_SELECTION.hostId = null;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
});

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

function ordinarySkill(waiting: ListedSkill["waiting"]): ListedSkill {
  return listedSkill({
    skillId: "ordinary-skill",
    builtIn: null,
    shared: "ordinary-v1",
    inUse: {
      version: "ordinary-v1",
      name: "ordinary-skill",
      description: "An ordinary skill.",
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(20),
      usedInstead: null,
    },
    waiting,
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
  return mountBuiltInPageWithOptions(shell, reviewer, role, {});
}

function mountBuiltInPageWithOptions(
  shell: SkillStoreShell,
  reviewer: boolean,
  role: "owner" | "admin" | "editor" | "viewer",
  options: BuiltInMountOptions,
): TeamPageHarness {
  shell.reviewer = reviewer;
  return mountSkillsPageWithHandlers(shell, "team", role, {
    "environment.host.list": () => ({
      hosts: [...(options.hosts ?? [VIEWING_HOST])],
    }),
    "environment.builtInSkills.list": () => {
      if (
        options.unsupportedHostId !== undefined &&
        VIEWING_SELECTION.hostId === options.unsupportedHostId
      ) {
        throw new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "This computer does not support built-in skills.",
          requestId: "unsupported-built-in-list",
          method: "environment.builtInSkills.list",
          fatalDetails: null,
        });
      }
      return options.listNotServed
        ? { outcome: "not_served" }
        : { outcome: "listed", release: RELEASE, skills: SHIPPED };
    },
    "environment.builtInSkills.read": ({ name }) => {
      if (options.failRead?.enabled) throw new Error("Built-in read failed.");
      return name === "traycer-pending"
        ? { outcome: "not_found" }
        : {
            outcome: "read",
            release: RELEASE,
            files: (options.readFiles ?? builtInFiles)(name),
          };
    },
  }).harness;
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
      inUse: null,
      waiting: [
        waitingChange({
          version: "pending-v1",
          name: "traycer-pending",
          by: byBot("Scribe"),
        }),
      ],
      shared: "marker-v1",
    });
    const shell = shellWith(
      changedSkill(undefined),
      retiredCopy,
      followingOnly,
      pendingCopy,
    );
    shell.deleted = [removedCopy];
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
      inUse: null,
      waiting: [
        waitingChange({
          version: "pending-v1",
          name: "traycer-pending",
          by: byBot("Scribe"),
        }),
      ],
      shared: "marker-v1",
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

  it("opens the recorded review from a removed built-in's approval line and keeps it in Deleted", async () => {
    const pending = listedSkill({
      skillId: "copy-removed",
      builtIn: { name: "traycer-removed", settled: "marker-v1" },
      shared: "marker-v1",
      inUse: null,
      waiting: [
        waitingChange({
          version: "restore-v1",
          name: "traycer-removed",
          by: byBot("Scribe"),
        }),
      ],
    });
    const shell = shellWith(pending);
    shell.deleted = [
      deletedBuiltIn({ skillId: "copy-removed", name: "traycer-removed" }),
    ];
    const releaseDeleted = shell.hold("deleted");
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("button", { name: "traycer-removed" }),
    );
    await waitFor(() => expect(shell.callsTo("deleted")).toHaveLength(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    releaseDeleted();

    const review = await screen.findByRole("dialog", {
      name: "traycer-removed",
    });
    expect(within(review).getByText(/Change from Scribe/)).toBeTruthy();
    await user.click(within(review).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(deleted.textContent).toContain("traycer-removed");
    expect(deleted.textContent).toContain("Built-in");
  });

  it("opens a changed built-in's stored detail over the host-needed card", async () => {
    const waiting = waitingChange({
      version: "change-v1",
      name: "traycer-changed",
      by: byBot("Scribe"),
    });
    const shell = shellWith(changedSkill({ waiting: [waiting] }));
    mountBuiltInPageWithOptions(shell, true, "admin", { hosts: [] });
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    const user = userEvent.setup();

    await user.click(
      within(strip).getByRole("button", { name: "traycer-changed" }),
    );

    const detail = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(await within(detail).findByText("Changed copy.")).toBeTruthy();
  });

  it("does not reopen an ordinary detail after it is removed and restored", async () => {
    const request = waitingChange({
      version: "ordinary-waiting",
      name: "ordinary-skill",
    });
    const shell = new SkillStoreShell();
    shell.skills = [ordinarySkill([request])];
    shell.addVersion(
      "ordinary-v1",
      { "SKILL.md": "Ordinary copy.\n" },
      { name: "ordinary-skill" },
    );
    shell.addVersion(
      "ordinary-restored-v1",
      { "SKILL.md": "Restored copy.\n" },
      { name: "ordinary-skill" },
    );
    shell.onWrite = (operation) => {
      if (operation.kind === "restore") {
        shell.skills = [ordinarySkill([])];
        shell.deleted = [];
        return answered({
          outcome: "live",
          skillId: "ordinary-skill",
          version: "ordinary-restored-v1",
        });
      }
      return answered({
        outcome: "live",
        skillId: "ordinary-skill",
        version: "ordinary-v1",
      });
    };
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(
      within(strip).getByRole("button", { name: "ordinary-skill" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "ordinary-skill" }),
    ).toBeTruthy();

    shell.skills = [];
    shell.deleted = [
      deletedSkill({
        skillId: "ordinary-skill",
        name: "ordinary-skill",
        restore: "ordinary-restored-v1",
      }),
    ];
    await act(async () => {
      await Promise.all([
        harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        }),
        harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        }),
      ]);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    await user.click(
      within(screen.getByLabelText("Deleted skills")).getByRole("button", {
        name: "Restore",
      }),
    );
    await screen.findByText("Restored");
    await user.click(screen.getByRole("tab", { name: "Built-in" }));

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the host-needed state when built-in skills are not served", async () => {
    mountBuiltInPageWithOptions(shellWith(), true, "admin", {
      listNotServed: true,
    });
    await openBuiltIn(userEvent.setup());

    expect((await screen.findByRole("status")).textContent).toContain(
      "Skills need a host running Acme.",
    );
  });

  it("offers another host after an unsupported built-in method and succeeds on Retry", async () => {
    const shell = shellWith();
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      hosts: [OLD_HOST, NEW_HOST],
      unsupportedHostId: OLD_HOST.hostId,
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();

    await user.click(screen.getByRole("combobox"));
    await user.click(
      await screen.findByRole("option", { name: "New computer" }),
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(VIEWING_SELECTION.hostId).toBe(NEW_HOST.hostId);
    expect(
      await screen.findByRole("button", { name: /^traycer-new/ }),
    ).toBeTruthy();
    expect(
      harness.paramsOf("environment.builtInSkills.list").length,
    ).toBeGreaterThan(1);
  });

  it("retries an independent failed shipped-file read", async () => {
    const failure = { enabled: true };
    mountBuiltInPageWithOptions(shellWith(), true, "admin", {
      failRead: failure,
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-new");
    expect(
      await within(dialog).findByText("Couldn't read this skill."),
    ).toBeTruthy();

    failure.enabled = false;
    await user.click(within(dialog).getByRole("button", { name: "Retry" }));

    expect(
      await within(dialog).findByRole("button", { name: "guide.txt" }),
    ).toBeTruthy();
  });

  it("filters to copies that have changed", async () => {
    const shell = shellWith(changedSkill(undefined));
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);

    await user.click(await screen.findByRole("button", { name: /^Changed/ }));

    expect(
      screen.getByRole("button", { name: /^traycer-changed/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^traycer-new/ })).toBeNull();
  });

  it("searches names and descriptions inside Changed", async () => {
    const shell = shellWith(changedSkill(undefined));
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    await user.click(await screen.findByRole("button", { name: /^Changed/ }));

    const searches = screen.getAllByRole("searchbox", {
      name: "Search skills",
    });
    expect(searches).toHaveLength(1);
    const search = searches.at(0);
    if (search === undefined) throw new Error("Built-in search did not render");
    await user.type(search, "Changed copy description");

    expect(
      screen.getByRole("button", {
        name: /traycer-changed.*Changed copy description/,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^traycer-new/ })).toBeNull();
    await user.clear(search);
    await user.type(search, "does not match");
    expect(await screen.findByText("No skills match.")).toBeTruthy();
  });

  it("shows no preview for undecodable and NUL files in the narrow shipped-file pane", async () => {
    setNarrowViewport();
    expect(window.matchMedia("(width < 768px)").matches).toBe(true);
    const shell = shellWith();
    mountBuiltInPageWithOptions(shell, true, "admin", {
      readFiles: (name) => [
        ...builtInFiles(name),
        { path: "broken.dat", content: btoa(String.fromCharCode(255)) },
        { path: "nul.txt", content: btoa("\u0000binary data") },
      ],
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-new");
    const fileList = within(dialog).getByRole("list");
    expect(fileList.className).toContain("max-h-[25dvh]");
    expect(fileList.parentElement?.className).toContain("sm:grid");

    await user.click(
      within(dialog).getByRole("button", { name: "broken.dat" }),
    );
    expect(
      await within(dialog).findByText("No preview for this file."),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "nul.txt" }));
    expect(
      await within(dialog).findByText("No preview for this file."),
    ).toBeTruthy();
  });

  it("restores the current Traycer marker from History after Keep yours", async () => {
    const update = waitingChange({
      version: "traycer-v1",
      name: "traycer-changed",
      by: FILED_BY_TRAYCER,
    });
    const shell = shellWith(changedSkill({ waiting: [update] }));
    shell.histories.set("copy-changed", [
      historyVersion({ version: "app-v0", reason: "First app version" }),
      historyVersion({ version: "ours-v1", reason: "Our current copy" }),
      historyVersion({
        version: "traycer-v1",
        shared: false,
        reason: "Traycer marker",
      }),
    ]);
    shell.addVersion(
      "app-v0",
      { "SKILL.md": "First app version.\n" },
      { name: "traycer-changed" },
    );
    shell.addVersion(
      "ours-v1",
      { "SKILL.md": "Changed copy.\n" },
      { name: "traycer-changed" },
    );
    shell.onWrite = (operation) => {
      if (operation.kind === "reconcile") {
        shell.skills = [
          changedSkill({
            shared: "ours-v1",
            inUse: {
              version: "ours-v1",
              name: "traycer-changed",
              description: "Changed copy.",
              places: [{ kind: "environment" }],
              changedAt: minutesAgo(20),
              usedInstead: null,
            },
            builtIn: { name: "traycer-changed", settled: "traycer-v1" },
            waiting: [],
          }),
        ];
        return answered({
          outcome: "live",
          skillId: "copy-changed",
          version: "ours-v1",
        });
      }
      shell.skills = [
        changedSkill({
          shared: "restored-v2",
          builtIn: { name: "traycer-changed", settled: "traycer-v1" },
          inUse: null,
          waiting: [],
        }),
      ];
      shell.addVersion(
        "restored-v2",
        { "SKILL.md": "Traycer marker.\n" },
        { name: "traycer-changed" },
      );
      return answered({
        outcome: "live",
        skillId: "copy-changed",
        version: "restored-v2",
      });
    };
    const user = userEvent.setup();
    mountBuiltInPage(shell, true, "admin");
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(within(strip).getByRole("button", { name: "Review" }));
    const review = await screen.findByRole("dialog");
    const keep = within(review).getByRole("button", { name: "Keep yours" });
    await waitFor(() => expect(keep.hasAttribute("disabled")).toBe(false));
    await user.click(keep);

    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-changed");
    await user.click(within(detail).getByRole("tab", { name: "History" }));
    const marker = await within(detail).findByRole("button", {
      name: /Traycer marker/,
    });
    await user.click(marker);
    await user.click(
      await within(detail).findByRole("button", {
        name: "Restore this version",
      }),
    );

    await waitFor(() => {
      expect(shell.writes().at(-1)).toMatchObject({
        kind: "restore",
        skillId: "copy-changed",
        base: "ours-v1",
        version: "traycer-v1",
        reason: "Restored",
      });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: "Built-in", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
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
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: /^Deleted/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByLabelText("Deleted skills").textContent).toContain(
      "traycer-new",
    );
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
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: "Built-in", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const followingDialog = await openShippedSkill(user, "traycer-changed");
    expect(within(followingDialog).getByText("Follows Traycer")).toBeTruthy();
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
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen
        .getByRole("tab", { name: /^Deleted/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      (await screen.findByLabelText("Deleted skills")).textContent,
    ).toContain("traycer-changed");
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
      screen
        .getByRole("tab", { name: "Built-in", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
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
        shared: "copy-v2",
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
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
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
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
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
