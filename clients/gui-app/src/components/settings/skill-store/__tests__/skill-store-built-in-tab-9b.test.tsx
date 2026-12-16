import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  requireViewingHostClient,
  requireTeamHostClient,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type { SkillList } from "@/lib/skill-store/skill-store-answers";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  SkillStoreShell,
  ENVIRONMENT_ID,
  answered,
  byBot,
  byPerson,
  deletedSkill,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPageWithHandlers,
  pageTab,
  signInAsPerson,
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
const FILED_BY_TRAYCER = { person: null, bot: null, traycer: true } as const;
const SHIPPED = [
  { name: "traycer-new", description: "The current shipped instructions." },
  { name: "traycer-changed", description: "Shipped before it was changed." },
  { name: "traycer-removed", description: "No longer shipped by this app." },
];
type BuiltInFile = { readonly path: string; readonly content: string };
type BuiltInCatalogEntry = {
  readonly name: string;
  readonly description: string;
};
type BuiltInCatalogState = {
  readonly failed: boolean;
  readonly release: string;
  readonly skills: readonly BuiltInCatalogEntry[];
};
type BuiltInMountOptions = {
  readonly hosts?: readonly (typeof VIEWING_HOST)[];
  readonly release?: string;
  readonly catalog?: BuiltInCatalogState;
  readonly listNotServed?: boolean;
  readonly unsupportedRequester?: "viewing";
  readonly failRead?: { enabled: boolean };
  readonly readBarrier?: Promise<void>;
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

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null) return null;
    return hostId === NEW_HOST.hostId
      ? requireTeamHostClient()
      : requireViewingHostClient();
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

function whenQueryState(
  harness: TeamPageHarness,
  queryKey: readonly unknown[],
  ready: () => boolean,
): Promise<void> {
  if (ready()) return Promise.resolve();
  const serializedKey = JSON.stringify(queryKey);
  return new Promise((resolve) => {
    let unsubscribe = (): void => {};
    let done = false;
    const check = (): void => {
      if (done || !ready()) return;
      done = true;
      unsubscribe();
      resolve();
    };
    unsubscribe = harness.queryClient.getQueryCache().subscribe((event) => {
      if (JSON.stringify(event.query.queryKey) === serializedKey) check();
    });
    check();
  });
}

function deletedBuiltIn(fields: {
  readonly skillId: string;
  readonly name: string;
}) {
  return { ...deletedSkill(fields), builtIn: true };
}

function ordinaryRemovedSkill() {
  return deletedSkill({
    skillId: "ordinary-removed",
    name: "ordinary-removed",
    deleted: {
      version: "ordinary-gone-v2",
      by: { person: "Dana", bot: null, traycer: false },
      at: minutesAgo(60),
    },
    restore: "ordinary-live-v1",
  });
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
  let mountedHarness: TeamPageHarness | null = null;
  const mounted = mountSkillsPageWithHandlers(shell, "team", role, {
    "environment.host.list": () => ({
      hosts: [...(options.hosts ?? [VIEWING_HOST])],
    }),
    "environment.builtInSkills.list": () => {
      if (
        options.unsupportedRequester === "viewing" &&
        mountedHarness?.messenger.calls.at(-1)?.authority.endpoint.hostId ===
          mockRemoteHostEntry.hostId
      ) {
        throw new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "This computer does not support built-in skills.",
          requestId: "unsupported-built-in-list",
          method: "environment.builtInSkills.list",
          fatalDetails: null,
        });
      }
      if (options.catalog?.failed === true)
        throw new Error("Built-in catalog read failed.");
      return options.listNotServed
        ? { outcome: "not_served" }
        : {
            outcome: "listed",
            release: options.catalog?.release ?? options.release ?? RELEASE,
            skills: [...(options.catalog?.skills ?? SHIPPED)],
          };
    },
    "environment.builtInSkills.read": async ({ name }) => {
      await options.readBarrier;
      if (options.failRead?.enabled) throw new Error("Built-in read failed.");
      return name === "traycer-pending"
        ? { outcome: "not_found" }
        : {
            outcome: "read",
            release: options.release ?? RELEASE,
            files: (options.readFiles ?? builtInFiles)(name),
          };
    },
  });
  mountedHarness = mounted.harness;
  return mounted.harness;
}

function pendingRemovedShell(): SkillStoreShell {
  const first = waitingChange({
    version: "first-v1",
    name: "traycer-removed",
    by: byBot("First agent"),
    at: minutesAgo(20),
  });
  const second = waitingChange({
    version: "second-v2",
    name: "traycer-removed",
    by: byPerson("Second submitter"),
    at: minutesAgo(5),
  });
  const pending = listedSkill({
    skillId: "copy-removed",
    builtIn: { name: "traycer-removed", settled: "marker-v1" },
    shared: "marker-v1",
    frozen: true,
    inUse: null,
    waiting: [first, second],
  });
  const shell = shellWith(pending);
  shell.addVersion(
    "marker-v1",
    { "SKILL.md": "Saved Traycer marker instructions.\n" },
    { name: "traycer-removed" },
  );
  shell.addVersion(
    "first-v1",
    { "SKILL.md": "First proposal instructions.\n" },
    { name: "traycer-removed" },
  );
  shell.addVersion(
    "second-v2",
    { "SKILL.md": "Second proposal instructions.\n" },
    { name: "traycer-removed" },
  );
  return shell;
}

function hostQueryKey(harness: TeamPageHarness, method: string) {
  const query = harness.queryClient
    .getQueryCache()
    .getAll()
    .find((entry) => entry.queryKey.includes(method));
  if (query === undefined) throw new Error(`No host query for ${method}`);
  return query.queryKey;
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

async function openPendingBuiltIn(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  const panel = screen.getByRole("tabpanel", { name: "Built-in" });
  const row = await within(panel).findByRole("button", {
    name: new RegExp(`^A change is waiting\\..*${name}`),
  });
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
      within(screen.getByRole("tabpanel", { name: "Built-in" })).getByRole(
        "button",
        { name: /^A change is waiting\..*traycer-pending/ },
      ),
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

    const dialog = await openPendingBuiltIn(user, "traycer-pending");

    expect(
      await within(dialog).findByText("Recorded Traycer marker content."),
    ).toBeTruthy();
  });

  it("keeps a recorded marker preview and offers Retry after a not-found host read fails", async () => {
    const failure = { enabled: false };
    const pending = listedSkill({
      skillId: "copy-pending",
      builtIn: { name: "traycer-pending", settled: "marker-v1" },
      shared: "marker-v1",
      frozen: true,
      inUse: null,
      waiting: [
        waitingChange({
          version: "pending-v1",
          name: "traycer-pending",
          by: byBot("Scribe"),
        }),
      ],
    });
    const shell = shellWith(pending);
    shell.addVersion(
      "marker-v1",
      { "SKILL.md": "Recorded Traycer marker content.\n" },
      { name: "traycer-pending" },
    );
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      failRead: failure,
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openPendingBuiltIn(user, "traycer-pending");
    expect(
      await within(dialog).findByText("Recorded Traycer marker content."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.read",
        ),
      ).toHaveLength(1);
    });
    const queryKey = hostQueryKey(harness, "environment.builtInSkills.read");
    expect(harness.queryClient.getQueryState(queryKey)?.status).toBe("success");

    failure.enabled = true;
    await act(async () => {
      await harness.queryClient.refetchQueries({ queryKey, exact: true });
    });
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(queryKey)).toMatchObject({
        status: "error",
        fetchStatus: "idle",
      });
    });

    expect(
      within(dialog).getByText("Recorded Traycer marker content."),
    ).toBeTruthy();
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    failure.enabled = false;
    await user.click(retry);

    await waitFor(() => {
      expect(harness.queryClient.getQueryState(queryKey)).toMatchObject({
        status: "success",
        fetchStatus: "idle",
      });
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.read",
        ),
      ).toHaveLength(3);
    });
    expect(
      within(dialog).getByText("Recorded Traycer marker content."),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Couldn't read this skill.")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("declines a pending restore for a removed built-in, then restores it from Deleted", async () => {
    const pending = listedSkill({
      skillId: "copy-removed",
      builtIn: { name: "traycer-removed", settled: "marker-v1" },
      shared: "gone-v1",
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
    shell.addVersion(
      "gone-v1",
      { "SKILL.md": "The deleted built-in copy.\n" },
      { name: "traycer-removed", gone: true },
    );
    const removed = deletedBuiltIn({
      skillId: "copy-removed",
      name: "traycer-removed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "marker-v1",
      },
    ];
    shell.onWrite = (operation) => {
      if (operation.kind === "reconcile") {
        expect(operation).toMatchObject({
          skillId: "copy-removed",
          base: "gone-v1",
          replaced: ["restore-v1"],
          result: { version: "gone-v1" },
          reason: "Declined",
        });
        shell.skills = [];
        shell.deleted = [
          {
            ...removed,
            deleted: {
              ...removed.deleted,
              version: "declined-gone-v2",
            },
            restore: "marker-v1",
          },
        ];
        return answered({
          outcome: "live",
          skillId: "copy-removed",
          version: "declined-gone-v2",
        });
      }
      shell.skills = [
        listedSkill({
          skillId: "copy-removed",
          builtIn: { name: "traycer-removed", settled: "marker-v1" },
          shared: "restored-v3",
          inUse: null,
          waiting: [],
        }),
      ];
      shell.deleted = [];
      return answered({
        outcome: "live",
        skillId: "copy-removed",
        version: "restored-v3",
      });
    };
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
    const waitingDeleted = await screen.findByLabelText("Deleted skills");
    expect(
      within(waitingDeleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    await user.click(await screen.findByRole("tab", { name: "Built-in" }));
    const pendingStrip = await screen.findByRole("region", {
      name: "Needs approval",
    });
    await user.click(
      within(pendingStrip).getByRole("button", { name: "traycer-removed" }),
    );
    const decision = await screen.findByRole("dialog", {
      name: "traycer-removed",
    });
    const decline = within(decision).getByRole("button", { name: "Decline" });
    await waitFor(() => {
      if (decline.hasAttribute("disabled"))
        throw new Error("Approval decision is not ready");
    });
    await user.click(decline);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(deleted.textContent).toContain("traycer-removed");
    expect(deleted.textContent).toContain("Built-in");
    const restore = within(deleted).getByRole("button", { name: "Restore" });
    await waitFor(() => expect(restore.hasAttribute("disabled")).toBe(false));
    await user.click(restore);

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "reconcile",
        "restore",
      ]);
    });
    expect(shell.writes().at(-1)).toMatchObject({
      kind: "restore",
      skillId: "copy-removed",
      base: "declined-gone-v2",
      version: "marker-v1",
    });
    expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
    await user.click(await screen.findByRole("tab", { name: "Built-in" }));
    const restored = await openShippedSkill(user, "traycer-removed");
    expect(within(restored).getByText("Follows Traycer")).toBeTruthy();
  });

  it("waits for the current Deleted answer before opening a pending built-in restore", async () => {
    const shell = shellWith();
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        ),
      ).toMatchObject({ status: "success", data: [] });
    });

    const waitingRestore = waitingChange({
      version: "restore-v2",
      name: "traycer-removed",
      reason: "Restored",
    });
    shell.skills = [
      listedSkill({
        skillId: "copy-removed",
        builtIn: { name: "traycer-removed", settled: "marker-v1" },
        shared: "gone-v1",
        frozen: true,
        inUse: null,
        waiting: [waitingRestore],
      }),
    ];
    shell.deleted = [
      {
        ...deletedBuiltIn({
          skillId: "copy-removed",
          name: "traycer-removed",
        }),
        deleted: {
          version: "gone-v1",
          by: byBot("Scribe"),
          at: minutesAgo(30),
        },
        restore: null,
      },
    ];
    const releaseDeleted = shell.hold("deleted");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(2);
      expect(shell.callsTo("deleted")).toHaveLength(2);
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.fetchStatus,
      ).toBe("fetching");
    });
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    try {
      await user.click(
        within(strip).getByRole("button", { name: "traycer-removed" }),
      );
      expect(
        screen.queryByRole("dialog", { name: "traycer-removed" }),
      ).toBeNull();
    } finally {
      releaseDeleted();
    }

    const review = await screen.findByRole("dialog", {
      name: "traycer-removed",
    });
    expect(within(review).getByText(/Change from Scribe/)).toBeTruthy();
  });

  it("opens a pending built-in comparison when its newer Deleted tombstone arrives before Skills", async () => {
    const first = waitingChange({
      version: "first-v1",
      name: "traycer-removed",
      by: byBot("First agent"),
      at: minutesAgo(20),
    });
    const second = waitingChange({
      version: "restore-v2",
      name: "traycer-removed",
      reason: "Restored",
      by: byPerson("Second submitter"),
      at: minutesAgo(5),
    });
    const pending = listedSkill({
      skillId: "copy-removed",
      builtIn: { name: "traycer-removed", settled: "marker-v1" },
      shared: "gone-v1",
      frozen: true,
      inUse: null,
      waiting: [first, second],
    });
    const shell = shellWith(pending);
    shell.addVersion(
      "gone-v1",
      { "SKILL.md": "Instructions before the newer removal.\n" },
      { name: "traycer-removed", gone: true },
    );
    shell.addVersion(
      "first-v1",
      { "SKILL.md": "First proposal instructions.\n" },
      { name: "traycer-removed" },
    );
    shell.addVersion(
      "restore-v2",
      { "SKILL.md": "Second proposal instructions.\n" },
      { name: "traycer-removed" },
    );
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "Needs approval" });
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
    await user.click(await screen.findByRole("tab", { name: "Built-in" }));

    shell.deleted = [
      {
        ...deletedBuiltIn({ skillId: "copy-removed", name: "traycer-removed" }),
        deleted: {
          version: "gone-v2",
          by: byBot("Scribe"),
          at: minutesAgo(5),
        },
        restore: null,
      },
    ];
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    const releaseList = shell.hold("list");
    const releaseDeleted = shell.hold("deleted");
    const listStarted = whenQueryState(
      harness,
      listKey,
      () =>
        harness.queryClient.getQueryState(listKey)?.fetchStatus === "fetching",
    );
    const deletedStarted = whenQueryState(
      harness,
      deletedKey,
      () =>
        harness.queryClient.getQueryState(deletedKey)?.fetchStatus ===
        "fetching",
    );
    try {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await Promise.all([listStarted, deletedStarted]);
      const strip = screen.getByRole("region", { name: "Needs approval" });
      const secondLine = within(strip)
        .getByText(/Second submitter/)
        .closest("div");
      if (secondLine === null) throw new Error("No row for Second submitter");
      await user.click(
        within(secondLine).getByRole("button", { name: "traycer-removed" }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();

      releaseDeleted();
      await whenQueryState(
        harness,
        deletedKey,
        () =>
          harness.queryClient.getQueryState(deletedKey)?.fetchStatus === "idle",
      );
      const review = await screen.findByRole("dialog", {
        name: "traycer-removed",
      });
      const comparison = await within(review).findByTestId("diff-patch");
      expect(
        within(review).getByText(/Change from Second submitter/),
      ).toBeTruthy();
      expect(comparison.textContent).toContain("Second proposal instructions.");
      expect(comparison.textContent).not.toContain(
        "First proposal instructions.",
      );
      expect(screen.queryByText("Follows Traycer")).toBeNull();
    } finally {
      releaseDeleted();
      releaseList();
    }
  });

  it.each([
    {
      condition: "the host does not serve built-in skills",
      options: { listNotServed: true },
      holdDeleted: true,
    },
    {
      condition: "no viewing computer is available",
      options: { hosts: [] },
      holdDeleted: false,
    },
  ])(
    "opens the clicked waiting built-in comparison when $condition",
    async ({ options, holdDeleted }) => {
      const shell = pendingRemovedShell();
      const releaseDeleted = holdDeleted ? shell.hold("deleted") : null;
      const harness = mountBuiltInPageWithOptions(
        shell,
        true,
        "admin",
        options,
      );
      const user = userEvent.setup();
      const deletedKey = skillStoreQueryKeys.deleted(
        SIGNED_IN_USER,
        ENVIRONMENT_ID,
      );
      const deletedStarted = whenQueryState(
        harness,
        deletedKey,
        () =>
          harness.queryClient.getQueryState(deletedKey)?.fetchStatus ===
          "fetching",
      );
      try {
        if (holdDeleted) await deletedStarted;
        else {
          await user.click(
            await screen.findByRole("tab", { name: /^Deleted/ }),
          );
          expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
          await user.click(await screen.findByRole("tab", { name: /^Skills/ }));
        }

        const strip = await screen.findByRole("region", {
          name: "Needs approval",
        });
        if (holdDeleted)
          expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
            status: "pending",
            fetchStatus: "fetching",
            data: undefined,
          });
        const secondLine = within(strip)
          .getByText(/Second submitter/)
          .closest("div");
        if (secondLine === null) throw new Error("No row for Second submitter");
        await user.click(
          within(secondLine).getByRole("button", {
            name: "traycer-removed",
          }),
        );

        const review = await screen.findByRole("dialog", {
          name: "traycer-removed",
        });
        expect(
          await within(review).findByText(/Change from Second submitter/),
        ).toBeTruthy();
        const comparison = await within(review).findByTestId("diff-patch");
        expect(comparison.textContent).toContain(
          "Second proposal instructions.",
        );
        expect(comparison.textContent).not.toContain(
          "First proposal instructions.",
        );
        if (releaseDeleted !== null) {
          expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
            status: "pending",
            fetchStatus: "fetching",
            data: undefined,
          });
          const listKey = skillStoreQueryKeys.list(
            SIGNED_IN_USER,
            ENVIRONMENT_ID,
          );
          shell.failing.set("deleted", {
            kind: "answered",
            status: 403,
            text: JSON.stringify({ code: "environment_action_forbidden" }),
          });
          const deletedRefused = whenQueryState(harness, deletedKey, () => {
            const state = harness.queryClient.getQueryState(deletedKey);
            return state?.fetchStatus === "idle" && state.data === null;
          });
          await act(async () => {
            releaseDeleted();
            await deletedRefused;
          });
          expect(screen.queryByRole("dialog")).toBeNull();
          expect(screen.getByText("Couldn't read Acme's skills.")).toBeTruthy();
          const retryButton = screen.getByRole("button", { name: "Retry" });
          expect(retryButton.hasAttribute("disabled")).toBe(false);

          shell.failing.delete("deleted");
          const deletedRecovered = whenQueryState(harness, deletedKey, () => {
            const state = harness.queryClient.getQueryState(deletedKey);
            return state?.fetchStatus === "idle" && Array.isArray(state.data);
          });
          await user.click(retryButton);
          await deletedRecovered;
          await whenQueryState(
            harness,
            listKey,
            () =>
              harness.queryClient.getQueryState(listKey)?.fetchStatus ===
              "idle",
          );
          const reopened = await screen.findByRole("dialog", {
            name: "traycer-removed",
          });
          expect(
            await within(reopened).findByText(/Change from Second submitter/),
          ).toBeTruthy();
          const reopenedComparison =
            await within(reopened).findByTestId("diff-patch");
          expect(reopenedComparison.textContent).toContain(
            "Second proposal instructions.",
          );
          expect(reopenedComparison.textContent).not.toContain(
            "First proposal instructions.",
          );

          shell.failing.set("deleted", {
            kind: "answered",
            status: 403,
            text: JSON.stringify({ code: "environment_action_forbidden" }),
          });
          const deletedRefusedAfterSettle = whenQueryState(
            harness,
            deletedKey,
            () => {
              const state = harness.queryClient.getQueryState(deletedKey);
              return state?.fetchStatus === "idle" && state.data === null;
            },
          );
          await act(async () => {
            window.dispatchEvent(new Event("focus"));
            await deletedRefusedAfterSettle;
            await whenQueryState(
              harness,
              listKey,
              () =>
                harness.queryClient.getQueryState(listKey)?.fetchStatus ===
                "idle",
            );
          });
          expect(
            screen.getByRole("dialog", { name: "traycer-removed" }),
          ).toBeTruthy();
        }
      } finally {
        releaseDeleted?.();
      }
    },
  );

  it("does not promote a cached Deleted answer to a settled review while its refetch is refused", async () => {
    const shell = pendingRemovedShell();
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      listNotServed: true,
    });
    const user = userEvent.setup();
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
    await user.click(await screen.findByRole("tab", { name: /^Skills/ }));
    await screen.findByRole("region", { name: "Needs approval" });

    const releaseDeleted = shell.hold("deleted");
    try {
      shell.failing.set("deleted", {
        kind: "answered",
        status: 403,
        text: JSON.stringify({ code: "environment_action_forbidden" }),
      });
      const refetching = whenQueryState(harness, deletedKey, () => {
        const state = harness.queryClient.getQueryState(deletedKey);
        return state?.fetchStatus === "fetching" && Array.isArray(state.data);
      });
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await refetching;
      const strip = screen.getByRole("region", { name: "Needs approval" });
      const secondLine = within(strip)
        .getByText(/Second submitter/)
        .closest("div");
      if (secondLine === null) throw new Error("No row for Second submitter");
      await user.click(
        within(secondLine).getByRole("button", { name: "traycer-removed" }),
      );
      const review = await screen.findByRole("dialog", {
        name: "traycer-removed",
      });
      expect(
        await within(review).findByText(/Change from Second submitter/),
      ).toBeTruthy();

      const refused = whenQueryState(harness, deletedKey, () => {
        const state = harness.queryClient.getQueryState(deletedKey);
        return state?.fetchStatus === "idle" && state.data === null;
      });
      await act(async () => {
        releaseDeleted();
        await refused;
      });

      expect(
        await screen.findByText("Couldn't read Acme's skills."),
      ).toBeTruthy();
      expect(
        screen.queryByRole("dialog", { name: "traycer-removed" }),
      ).toBeNull();
      const retry = screen.getByRole("button", { name: "Retry" });
      expect(retry.hasAttribute("disabled")).toBe(false);
    } finally {
      releaseDeleted();
    }
  });

  it("reports a refused preflight when removing a stored following copy", async () => {
    const following = listedSkill({
      skillId: "copy-new",
      builtIn: { name: "traycer-new", settled: "marker-v1" },
      shared: "marker-v1",
      frozen: true,
      inUse: null,
      waiting: [],
    });
    const shell = shellWith(following);
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-new");
    await user.click(within(detail).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });

    shell.failing.set("list", {
      kind: "answered",
      status: 403,
      text: JSON.stringify({ code: "environment_action_forbidden" }),
    });
    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );

    expect(
      await screen.findByText("Couldn't remove traycer-new."),
    ).toBeTruthy();
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(
      screen.queryByText("This changed while you were looking."),
    ).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
    ).toBeNull();
    expect(shell.writes()).toEqual([]);
  });

  it("lets a member restore a built-in after the idle list confirms no wait", async () => {
    const waiting = waitingChange({
      version: "pending-v1",
      name: "traycer-removed",
    });
    const shell = shellWith(
      listedSkill({
        skillId: "copy-removed",
        builtIn: { name: "traycer-removed", settled: "marker-v1" },
        shared: "gone-v1",
        frozen: true,
        inUse: null,
        waiting: [waiting],
      }),
    );
    const removed = deletedBuiltIn({
      skillId: "copy-removed",
      name: "traycer-removed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "marker-v1",
      },
    ];
    const releaseInitialList = shell.hold("list");
    shell.onWrite = () => {
      const restore = waitingChange({
        version: "restore-pending-v2",
        name: "traycer-removed",
        reason: "Restored",
        by: { person: "Me", bot: null },
      });
      shell.skills = [
        listedSkill({
          skillId: "copy-removed",
          builtIn: { name: "traycer-removed", settled: "marker-v1" },
          shared: "gone-v1",
          frozen: true,
          reviewer: false,
          inUse: null,
          waiting: [restore],
        }),
      ];
      return answered({
        outcome: "waiting",
        skillId: "copy-removed",
        version: "restore-pending-v2",
      });
    };
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");

    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    expect(within(deleted).queryByText("A change is waiting.")).toBeNull();
    releaseInitialList();

    expect(
      await within(deleted).findByText("A change is waiting."),
    ).toBeTruthy();
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();

    shell.skills = [];
    const releaseRefetch = shell.hold("list");
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(shell.callsTo("list")).toHaveLength(2));
    expect(within(deleted).queryByText("A change is waiting.")).toBeNull();
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    releaseRefetch();

    const restore = await within(deleted).findByRole("button", {
      name: "Restore",
    });
    await user.click(restore);

    await findNotice("Sent for approval");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "copy-removed",
        base: "gone-v1",
        version: "marker-v1",
        reason: "Restored",
      },
    ]);
    expect(
      await within(deleted).findByText("A change is waiting."),
    ).toBeTruthy();
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    await user.click(await screen.findByRole("tab", { name: "Built-in" }));
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(
      within(strip).getByRole("button", { name: "traycer-removed" }),
    ).toBeTruthy();
    expect(harness.queryClient.isFetching()).toBe(0);
  });

  it("keeps a built-in Deleted row when the Skills read fails, but withholds Restore", async () => {
    const shell = shellWith();
    const removed = deletedBuiltIn({
      skillId: "copy-removed",
      name: "traycer-removed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "marker-v1",
      },
    ];
    shell.failing.set("list", { kind: "no_response" });
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error");
    });

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(await screen.findByText("traycer-removed")).toBeTruthy();
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    pageTab("Deleted", 1);
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("keeps an ordinary Deleted skill restorable when the Skills read fails", async () => {
    const shell = shellWith();
    shell.deleted = [ordinaryRemovedSkill()];
    shell.failing.set("list", { kind: "no_response" });
    shell.onWrite = () => {
      shell.failing.delete("list");
      shell.deleted = [];
      shell.skills = [
        listedSkill({
          skillId: "ordinary-removed",
          shared: "ordinary-restored-v3",
          inUse: {
            version: "ordinary-restored-v3",
            name: "ordinary-removed",
            description: "Restored ordinary skill.",
            places: [{ kind: "environment" }],
            changedAt: Date.now(),
            usedInstead: null,
          },
        }),
      ];
      return answered({
        outcome: "live",
        skillId: "ordinary-removed",
        version: "ordinary-restored-v3",
      });
    };
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error");
    });

    expect(await screen.findByText("ordinary-removed")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Restore" }));

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "restore",
          skillId: "ordinary-removed",
          base: "ordinary-gone-v2",
          version: "ordinary-live-v1",
          reason: "Restored",
        },
      ]);
    });
    expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
  });

  it.each(["list", "deleted"] as const)(
    "clears Deleted on %s access refusal and recovers it through Retry",
    async (route) => {
      const shell = shellWith();
      shell.deleted = [ordinaryRemovedSkill()];
      const harness = mountBuiltInPage(shell, false, "editor");
      const user = userEvent.setup();
      await waitFor(() => {
        expect(shell.callsTo("list")).toHaveLength(1);
        expect(shell.callsTo("deleted")).toHaveLength(1);
      });
      await waitFor(() => {
        expect(
          harness.queryClient.getQueryState(
            skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
          )?.status,
        ).toBe("success");
        expect(
          harness.queryClient.getQueryState(
            skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
          )?.status,
        ).toBe("success");
      });
      await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
      const panel = within(screen.getByRole("tabpanel", { name: /^Deleted/ }));
      expect(await panel.findByText("ordinary-removed")).toBeTruthy();
      pageTab("Deleted", 1);

      shell.failing.set(route, {
        kind: "answered",
        status: 403,
        text: JSON.stringify({ code: "environment_action_forbidden" }),
      });
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => {
        expect(shell.callsTo(route)).toHaveLength(2);
      });
      await waitFor(() => {
        expect(
          harness.queryClient.getQueryState(
            route === "list"
              ? skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID)
              : skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
          )?.fetchStatus,
        ).toBe("idle");
      });

      expect(
        await panel.findByText("Couldn't read Acme's skills."),
      ).toBeTruthy();
      const retry = panel.getByRole("button", { name: "Retry" });
      expect(panel.queryByText("ordinary-removed")).toBeNull();
      expect(panel.queryByRole("button", { name: "Restore" })).toBeNull();
      pageTab("Skills", 0);
      pageTab("Deleted", 0);

      shell.failing.delete(route);
      await user.click(retry);
      const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
      const deletedKey = skillStoreQueryKeys.deleted(
        SIGNED_IN_USER,
        ENVIRONMENT_ID,
      );
      await waitFor(() => {
        expect(shell.callsTo("list")).toHaveLength(3);
        expect(shell.callsTo("deleted")).toHaveLength(3);
        expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
          status: "success",
          fetchStatus: "idle",
          data: { skills: [] },
        });
        expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
          status: "success",
          fetchStatus: "idle",
          data: [expect.objectContaining({ skillId: "ordinary-removed" })],
        });
      });
      expect(await panel.findByText("ordinary-removed")).toBeTruthy();
      expect(
        panel.getByRole("button", { name: "Restore" }).hasAttribute("disabled"),
      ).toBe(false);
      expect(panel.queryByText("Couldn't read Acme's skills.")).toBeNull();
      expect(panel.queryByRole("button", { name: "Retry" })).toBeNull();
      pageTab("Deleted", 1);
    },
  );

  it("shows ordinary and built-in Deleted rows beside Retry after a Skills transport failure, with Restore only for the ordinary row", async () => {
    const shell = shellWith();
    shell.deleted = [
      deletedBuiltIn({
        skillId: "copy-removed",
        name: "traycer-removed",
      }),
      ordinaryRemovedSkill(),
    ];
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(1);
      expect(shell.callsTo("deleted")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
    });
    shell.failing.set("list", { kind: "no_response" });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error");
    });

    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    pageTab("Deleted", 2);
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(within(deleted).getByText("traycer-removed")).toBeTruthy();
    expect(within(deleted).getByText("ordinary-removed")).toBeTruthy();
    expect(
      within(deleted).getAllByRole("button", { name: "Restore" }),
    ).toHaveLength(1);
    const builtInRow = within(deleted)
      .getByText("traycer-removed")
      .closest("div.grid");
    if (!(builtInRow instanceof HTMLElement))
      throw new Error("the built-in Deleted row was not rendered");
    expect(
      within(builtInRow).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
  });

  it("keeps ordinary Deleted rows beside Retry and omits a stale built-in that conflicts with the cached live list", async () => {
    const shell = shellWith(changedSkill({ frozen: true }));
    shell.deleted = [
      deletedBuiltIn({
        skillId: "copy-changed",
        name: "traycer-changed",
      }),
      deletedSkill({
        skillId: "ordinary-removed",
        name: "ordinary-removed",
        deleted: {
          version: "ordinary-gone-v2",
          by: { person: "Dana", bot: null, traycer: false },
          at: minutesAgo(60),
        },
        restore: "ordinary-live-v1",
      }),
    ];
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(1);
      expect(shell.callsTo("deleted")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
    });
    shell.failing.set("list", { kind: "no_response" });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error");
    });
    shell.onWrite = () => {
      shell.deleted = shell.deleted.filter(
        (skill) => skill.skillId !== "ordinary-removed",
      );
      shell.skills = [
        ...shell.skills,
        listedSkill({
          skillId: "ordinary-removed",
          shared: "ordinary-restored-v3",
          inUse: {
            version: "ordinary-restored-v3",
            name: "ordinary-removed",
            description: "Restored ordinary skill.",
            places: [{ kind: "environment" }],
            changedAt: Date.now(),
            usedInstead: null,
          },
        }),
      ];
      return answered({
        outcome: "live",
        skillId: "ordinary-removed",
        version: "ordinary-restored-v3",
      });
    };
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(within(deleted).queryByText("traycer-changed")).toBeNull();

    const ordinaryRow = within(deleted)
      .getByText("ordinary-removed")
      .closest("div.grid");
    if (!(ordinaryRow instanceof HTMLElement))
      throw new Error("the ordinary Deleted row was not rendered");
    await user.click(
      within(ordinaryRow).getByRole("button", { name: "Restore" }),
    );

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "restore",
          skillId: "ordinary-removed",
          base: "ordinary-gone-v2",
          version: "ordinary-live-v1",
          reason: "Restored",
        },
      ]);
    });
  });

  it.each([
    { action: "Reset", menu: "Reset" },
    { action: "Remove", menu: "Remove" },
  ])(
    "disables an open $action confirmation while the list refreshes",
    async ({ action, menu }) => {
      const shell = shellWith(changedSkill({ frozen: true }));
      const waiting = waitingChange({
        version: "traycer-next-v1",
        name: "traycer-changed",
        by: FILED_BY_TRAYCER,
      });
      const harness = mountBuiltInPage(shell, true, "admin");
      const user = userEvent.setup();
      await openBuiltIn(user);
      const detail = await openShippedSkill(user, "traycer-changed");
      await user.click(within(detail).getByRole("button", { name: "More" }));
      await user.click(await screen.findByRole("menuitem", { name: menu }));
      const confirmation = await screen.findByRole("dialog", {
        name: `${action} traycer-changed?`,
      });

      shell.skills = [changedSkill({ frozen: true, waiting: [waiting] })];
      const releaseList = shell.hold("list");
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() =>
        expect(
          harness.queryClient.getQueryState(
            skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
          )?.fetchStatus,
        ).toBe("fetching"),
      );

      try {
        const confirm = within(confirmation).getByRole("button", {
          name: action,
        });
        expect(confirm.hasAttribute("disabled")).toBe(true);
        await user.click(confirm);
        expect(shell.writes()).toEqual([]);
      } finally {
        releaseList();
      }

      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", {
            name: `${action} traycer-changed?`,
          }),
        ).toBeNull(),
      );
      expect(shell.writes()).toEqual([]);
      expect(
        within(
          screen.getByRole("dialog", { name: "traycer-changed" }),
        ).getByText("Traycer has an update."),
      ).toBeTruthy();
    },
  );

  it("withholds Deleted Restore while a current list refresh is still in flight", async () => {
    const shell = shellWith();
    const removed = deletedBuiltIn({
      skillId: "copy-removed",
      name: "traycer-removed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "settled-v1",
      },
    ];
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    const deleted = await screen.findByLabelText("Deleted skills");
    expect(
      await within(deleted).findByRole("button", { name: "Restore" }),
    ).toBeTruthy();

    shell.skills = [
      listedSkill({
        skillId: "copy-removed",
        builtIn: { name: "traycer-removed", settled: "settled-v1" },
        shared: "gone-v1",
        inUse: null,
        waiting: [
          waitingChange({
            version: "restore-waiting-v1",
            name: "traycer-removed",
            reason: "Restored",
          }),
        ],
      }),
    ];
    const releaseList = shell.hold("list");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.fetchStatus,
      ).toBe("fetching"),
    );
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    releaseList();

    expect(
      await within(deleted).findByText("A change is waiting."),
    ).toBeTruthy();
    expect(
      within(deleted).queryByRole("button", { name: "Restore" }),
    ).toBeNull();
    expect(shell.writes()).toEqual([]);
  });

  it("shows a failed Deleted refresh beside the live built-in row and withholds stale Restore", async () => {
    const shell = shellWith();
    const removed = deletedBuiltIn({
      skillId: "copy-changed",
      name: "traycer-changed",
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "settled-v1",
      },
    ];
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await openBuiltIn(user);
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success"),
    );

    shell.skills = [changedSkill({ frozen: true })];
    shell.failing.set("deleted", { kind: "no_response" });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(shell.callsTo("deleted")).toHaveLength(2));
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.fetchStatus,
      ).toBe("idle"),
    );
    await waitFor(() =>
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("error"),
    );

    expect(
      await screen.findByRole("button", {
        name: /traycer-changed.*Changed copy description\./,
      }),
    ).toBeTruthy();
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    await user.click(await screen.findByRole("tab", { name: /^Deleted/ }));
    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("traycer-changed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("withholds History Restore until the list and Deleted reads are current", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.addVersion(
      "earlier-v1",
      { "SKILL.md": "Earlier copy.\n" },
      { name: "traycer-changed" },
    );
    shell.histories.set("copy-changed", [
      historyVersion({ version: "copy-v2", reason: "Current copy" }),
      historyVersion({ version: "earlier-v1", reason: "Earlier copy" }),
    ]);
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-changed");
    await user.click(within(detail).getByRole("tab", { name: "History" }));
    await user.click(
      await within(detail).findByRole("button", { name: /Earlier copy/ }),
    );
    const restore = (): HTMLElement =>
      within(detail).getByRole("button", { name: "Restore this version" });
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    const listReads =
      harness.queryClient.getQueryState(listKey)?.dataUpdateCount ?? 0;
    const deletedReads =
      harness.queryClient.getQueryState(deletedKey)?.dataUpdateCount ?? 0;
    const releaseDeleted = shell.hold("deleted");
    const listCompleted = waitFor(() => {
      expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
        fetchStatus: "idle",
      });
      expect(
        harness.queryClient.getQueryState(listKey)?.dataUpdateCount,
      ).toBeGreaterThan(listReads);
    });
    const deletedHeld = waitFor(() =>
      expect(harness.queryClient.getQueryState(deletedKey)?.fetchStatus).toBe(
        "fetching",
      ),
    );
    try {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await Promise.all([listCompleted, deletedHeld]);
      expect(restore().hasAttribute("disabled")).toBe(true);
      expect(shell.writes()).toEqual([]);
    } finally {
      releaseDeleted();
    }
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
        fetchStatus: "idle",
      });
      expect(
        harness.queryClient.getQueryState(deletedKey)?.dataUpdateCount,
      ).toBeGreaterThan(deletedReads);
    });
    expect(restore().hasAttribute("disabled")).toBe(false);

    const refreshedListReads =
      harness.queryClient.getQueryState(listKey)?.dataUpdateCount ?? 0;
    const refreshedDeletedReads =
      harness.queryClient.getQueryState(deletedKey)?.dataUpdateCount ?? 0;
    const releaseList = shell.hold("list");
    const listHeld = waitFor(() =>
      expect(harness.queryClient.getQueryState(listKey)?.fetchStatus).toBe(
        "fetching",
      ),
    );
    const deletedCompleted = waitFor(() => {
      expect(harness.queryClient.getQueryState(deletedKey)).toMatchObject({
        fetchStatus: "idle",
      });
      expect(
        harness.queryClient.getQueryState(deletedKey)?.dataUpdateCount,
      ).toBeGreaterThan(refreshedDeletedReads);
    });
    try {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await Promise.all([listHeld, deletedCompleted]);
      expect(restore().hasAttribute("disabled")).toBe(true);
      expect(shell.writes()).toEqual([]);
    } finally {
      releaseList();
    }
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
        fetchStatus: "idle",
      });
      expect(
        harness.queryClient.getQueryState(listKey)?.dataUpdateCount,
      ).toBeGreaterThan(refreshedListReads);
    });
    expect(restore().hasAttribute("disabled")).toBe(false);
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

  it("keeps a direct Changed detail open after its viewing host disappears", async () => {
    const hosts = [VIEWING_HOST];
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      hosts,
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    await user.click(await screen.findByRole("button", { name: /^Changed/ }));
    await user.click(
      await screen.findByRole("button", {
        name: /traycer-changed.*Changed copy description\./,
      }),
    );
    const detail = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(await within(detail).findByText("Changed copy.")).toBeTruthy();

    hosts.splice(0, 1);
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: environmentCloudQuery(
          "environment.host.list",
          { environmentId: ENVIRONMENT_ID },
          SIGNED_IN_USER,
          [],
        ).queryKey,
      });
    });

    expect(
      await screen.findByText("Skills need a host running Acme."),
    ).toBeTruthy();
    const stillOpen = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(await within(stillOpen).findByText("Changed copy.")).toBeTruthy();
  });

  it("moves an open Changed detail to Follows Traycer after a refreshed list", async () => {
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    await user.click(await screen.findByRole("button", { name: /^Changed/ }));
    await user.click(
      await screen.findByRole("button", {
        name: /traycer-changed.*Changed copy description\./,
      }),
    );
    const detail = await screen.findByRole("dialog", {
      name: "traycer-changed",
    });
    expect(await within(detail).findByText("Changed copy.")).toBeTruthy();

    shell.skills = [
      changedSkill({
        shared: "reset-v3",
        builtIn: { name: "traycer-changed", settled: "settled-v1" },
        inUse: null,
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    expect(await screen.findByText("Follows Traycer")).toBeTruthy();
  });

  it("keeps the selected stored file when the in-use version is reread", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.addVersion(
      "copy-v2",
      {
        "SKILL.md": "Changed copy.\n",
        "guide.txt": "Guide from the first version.\n",
      },
      { name: "traycer-changed" },
    );
    shell.addVersion(
      "copy-v3",
      {
        "SKILL.md": "Changed copy, revised.\n",
        "guide.txt": "Guide from the reread version.\n",
      },
      { name: "traycer-changed" },
    );
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-changed");
    const guide = within(detail).getByRole("button", { name: "guide.txt" });
    await user.click(guide);
    expect(
      await within(detail).findByText("Guide from the first version."),
    ).toBeTruthy();

    shell.skills = [
      changedSkill({
        shared: "copy-v3",
        inUse: {
          version: "copy-v3",
          name: "traycer-changed",
          description: "Changed copy description, revised.",
          places: [{ kind: "environment" }],
          changedAt: minutesAgo(2),
          usedInstead: null,
        },
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    expect(
      await within(detail).findByText("Guide from the reread version."),
    ).toBeTruthy();
    expect(
      within(detail)
        .getByRole("button", { name: "guide.txt" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("keeps an ordinary detail closed after removal and restore arrive through page reads", async () => {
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
    expect(
      screen
        .getByRole("tab", { name: "Built-in", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");

    shell.skills = [ordinarySkill([])];
    shell.deleted = [];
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

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen
        .getByRole("tab", { name: "Built-in", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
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

  it.each([
    ["no eligible viewing computer", { hosts: [] }],
    ["the host does not serve built-in skills", { listNotServed: true }],
  ] as const)(
    "shows the first Skills read failure with computer guidance when %s",
    async (_condition, options) => {
      const shell = shellWith();
      shell.failing.set("list", { kind: "no_response" });
      mountBuiltInPageWithOptions(shell, true, "admin", options);
      await openBuiltIn(userEvent.setup());

      await waitFor(() => {
        expect(screen.getByText("Couldn't read Acme's skills.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
        expect(
          screen
            .getAllByRole("status")
            .some((status) =>
              status.textContent.includes("Skills need a host running Acme."),
            ),
        ).toBe(true);
      });
      expect(
        screen.queryByRole("button", {
          name: /^traycer-(new|changed|removed)/,
        }),
      ).toBeNull();
    },
  );

  it("automatically recovers on another host after an unsupported built-in method", async () => {
    const shell = shellWith();
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      hosts: [OLD_HOST, NEW_HOST],
      unsupportedRequester: "viewing",
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();

    await user.click(
      screen.getByRole("combobox", { name: "Use another host" }),
    );
    await user.click(
      await screen.findByRole("option", { name: /^New computer\b/ }),
    );
    expect(
      await screen.findByRole("button", { name: /^traycer-new/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await waitFor(() => {
      const requestHostIds = harness.messenger.calls
        .filter((call) => call.method === "environment.builtInSkills.list")
        .map((call) => call.authority.endpoint.hostId);
      expect(requestHostIds).toContain(mockRemoteHostEntry.hostId);
      expect(requestHostIds).toContain(mockLocalHostEntry.hostId);
    });
  });

  it("shows Retry beside cached Built-in rows after a catalog refresh fails, then replaces the catalog on retry", async () => {
    const catalog: {
      failed: boolean;
      release: string;
      skills: readonly BuiltInCatalogEntry[];
    } = {
      failed: false,
      release: RELEASE,
      skills: SHIPPED,
    };
    const harness = mountBuiltInPageWithOptions(shellWith(), true, "admin", {
      catalog,
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    expect(
      await screen.findByRole("button", { name: /^traycer-new/ }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.list",
        ),
      ).toHaveLength(1);
    });
    const queryKey = hostQueryKey(harness, "environment.builtInSkills.list");

    catalog.failed = true;
    await act(async () => {
      await harness.queryClient.refetchQueries({ queryKey, exact: true });
    });
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(queryKey)).toMatchObject({
        status: "error",
        fetchStatus: "idle",
      });
    });
    expect(screen.getByRole("button", { name: /^traycer-new/ })).toBeTruthy();
    const retry = await screen.findByRole("button", { name: "Retry" });

    catalog.failed = false;
    catalog.release = "app-v2";
    catalog.skills = [
      ...SHIPPED,
      { name: "traycer-later", description: "Added in the next release." },
    ];
    await user.click(retry);

    expect(
      await screen.findByRole("button", { name: /^traycer-later/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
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

  it("keeps the selected shipped file and cached preview with Retry after a same-key read fails, then refreshes it", async () => {
    const failure = { enabled: false };
    let guideText = "Initial cached guide.";
    const readFiles = (name: string): BuiltInFile[] =>
      builtInFiles(name).map((file) =>
        file.path === "guide.txt"
          ? { ...file, content: btoa(`${guideText}\n`) }
          : file,
      );
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        inUse: null,
        waiting: [],
      }),
    );
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      failRead: failure,
      readFiles,
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-new");
    const guide = await within(dialog).findByRole("button", {
      name: "guide.txt",
    });
    await user.click(guide);
    expect(
      await within(dialog).findByText("Initial cached guide."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.read",
        ),
      ).toHaveLength(1);
    });
    const queryKey = hostQueryKey(harness, "environment.builtInSkills.read");

    failure.enabled = true;
    await act(async () => {
      await harness.queryClient.refetchQueries({ queryKey, exact: true });
    });
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(queryKey)).toMatchObject({
        status: "error",
        fetchStatus: "idle",
      });
    });

    expect(
      within(dialog)
        .getByRole("button", { name: "guide.txt" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(dialog).getByText("Initial cached guide.")).toBeTruthy();
    const retry = await within(dialog).findByRole("button", {
      name: "Retry",
    });
    guideText = "Refreshed guide.";
    failure.enabled = false;
    await user.click(retry);

    expect(await within(dialog).findByText("Refreshed guide.")).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("button", { name: "guide.txt" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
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

  it("shows no preview for undecodable and NUL files with a readable file between", async () => {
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

    await user.click(
      within(dialog).getByRole("button", { name: "broken.dat" }),
    );
    expect(
      await within(dialog).findByText("No preview for this file."),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "guide.txt" }));
    expect(
      await within(dialog).findByText(
        "Detailed built-in guide for traycer-new.",
      ),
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
    const shell = shellWith(
      changedSkill({
        frozen: true,
        shared: "ours-v1",
        inUse: {
          version: "ours-v1",
          name: "traycer-changed",
          description: "Changed copy.",
          places: [{ kind: "environment" }],
          changedAt: minutesAgo(20),
          usedInstead: null,
        },
        builtIn: { name: "traycer-changed", settled: "app-v0" },
        waiting: [update],
      }),
    );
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
    shell.addVersion(
      "traycer-v1",
      { "SKILL.md": "New shipped instructions.\n" },
      { name: "traycer-changed" },
    );
    shell.addVersion(
      "decline-v2",
      { "SKILL.md": "Changed copy.\n" },
      { name: "traycer-changed" },
    );
    shell.onWrite = (operation) => {
      if (operation.kind === "reconcile") {
        expect(operation).toMatchObject({
          skillId: "copy-changed",
          base: "ours-v1",
          replaced: ["traycer-v1"],
          result: { version: "ours-v1" },
          reason: "Declined",
        });
        shell.histories.set("copy-changed", [
          historyVersion({
            version: "app-v0",
            reason: "First app version",
            at: minutesAgo(240),
          }),
          historyVersion({
            version: "ours-v1",
            reason: "Our current copy",
            at: minutesAgo(120),
          }),
          historyVersion({
            version: "traycer-v1",
            by: FILED_BY_TRAYCER,
            shared: false,
            reason: "Traycer's version",
            at: minutesAgo(60),
          }),
          historyVersion({
            version: "decline-v2",
            reason: "Declined",
            settled: { took: "nothing" },
            at: minutesAgo(1),
          }),
        ]);
        shell.skills = [
          changedSkill({
            frozen: true,
            shared: "decline-v2",
            inUse: {
              version: "decline-v2",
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
          version: "decline-v2",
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
    const teamVersion = await within(detail).findByRole("button", {
      name: /Our current copy/,
    });
    await user.click(teamVersion);
    const teamDiff = await within(detail).findByTestId("diff-patch");
    expect(teamDiff.textContent).toContain("-First app version.");
    expect(teamDiff.textContent).toContain("+Changed copy.");
    expect(teamDiff.textContent).not.toContain("New shipped instructions.");
    expect(within(teamVersion).getByText("Current")).toBeTruthy();
    const marker = await within(detail).findByRole("button", {
      name: /Traycer.*Traycer's version/,
    });
    expect(within(marker).getByText("Traycer's version")).toBeTruthy();
    expect(within(marker).getByText("Traycer")).toBeTruthy();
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
        base: "decline-v2",
        version: "traycer-v1",
        reason: "Restored",
      });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
    expect(
      screen
        .getByRole("tab", { name: "Built-in", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const following = await openShippedSkill(user, "traycer-changed");
    expect(within(following).getByText("Follows Traycer")).toBeTruthy();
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

  it("does not offer widening from a changed built-in", async () => {
    const shell = shellWith(changedSkill(undefined));
    mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const dialog = await openShippedSkill(user, "traycer-changed");

    expect(within(dialog).queryByRole("button", { name: "Team" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "More" }));
    expect(screen.queryByRole("menuitem", { name: "Widen" })).toBeNull();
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
    const shell = shellWith(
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
        builtIn: { name: "traycer-changed", settled: "app-v0" },
        waiting: [update],
      }),
    );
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

  it("adopts the changed shipped release before unfreezing an existing following copy", async () => {
    const releaseBFiles = [
      {
        path: "SKILL.md",
        content: btoa(
          "---\nname: traycer-new\ndescription: Instructions for traycer-new.\n---\nRelease B instructions.\n",
        ),
      },
      {
        path: "guide.txt",
        content: btoa("Release B guide.\n"),
      },
    ];
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "release-a-v1" },
        shared: "release-a-v1",
        frozen: true,
        inUse: null,
        waiting: [],
      }),
    );
    shell.addVersion(
      "release-a-v1",
      { "SKILL.md": "Release A instructions.\n" },
      { name: "traycer-new" },
    );
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        shell.skills = [
          listedSkill({
            skillId: "copy-new",
            builtIn: { name: "traycer-new", settled: "release-b-v2" },
            shared: "release-b-v2",
            frozen: true,
            inUse: null,
            waiting: [],
          }),
        ];
        shell.addVersion(
          "release-b-v2",
          { "SKILL.md": "Release B instructions.\n" },
          { name: "traycer-new" },
        );
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "release-b-v2",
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
    mountBuiltInPageWithOptions(shell, true, "admin", {
      release: "app-v2",
      readFiles: () => releaseBFiles,
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-new");
    await within(detail).findByText("Follows Traycer");

    await user.click(within(detail).getByRole("switch", { name: "Frozen" }));

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "freeze",
      ]);
    });
    expect(shell.writes()[0]).toMatchObject({
      kind: "adopt",
      release: "app-v2",
      files: releaseBFiles,
    });
    expect(shell.writes()[1]).toMatchObject({
      kind: "freeze",
      skillId: "copy-new",
      frozen: false,
      reason: "Unfrozen",
    });
    await waitFor(() => {
      expect(
        within(detail)
          .getByRole("switch", { name: "Frozen" })
          .getAttribute("aria-checked"),
      ).toBe("false");
    });
  });

  it("uses the following copy's existing skill ID when it is frozen", async () => {
    const shell = shellWith(
      listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        inUse: null,
      }),
    );
    shell.onWrite = () => {
      shell.skills = shell.skills.map((skill) => ({ ...skill, frozen: true }));
      return answered({ outcome: "frozen", skillId: "copy-new", held: [] });
    };
    const shippedRead = Promise.withResolvers<void>();
    const harness = mountBuiltInPageWithOptions(shell, true, "admin", {
      readBarrier: shippedRead.promise,
    });
    const user = userEvent.setup();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-new");
    await waitFor(() =>
      expect(
        harness.messenger.calls.filter(
          (call) => call.method === "environment.builtInSkills.read",
        ),
      ).toHaveLength(1),
    );
    const callsBeforeFreeze = shell.calls.length;
    const freeze = within(detail).getByRole("switch", { name: "Frozen" });
    expect(freeze.hasAttribute("disabled")).toBe(false);
    await user.click(freeze);

    await waitFor(() =>
      expect(shell.writes()).toEqual([
        {
          kind: "freeze",
          skillId: "copy-new",
          frozen: true,
          reason: "Frozen",
        },
      ]),
    );
    expect(
      harness.messenger.calls.filter(
        (call) => call.method === "environment.builtInSkills.read",
      ),
    ).toHaveLength(1);
    const actionCalls = shell.calls.slice(callsBeforeFreeze);
    const freezeCallIndex = actionCalls.findIndex(
      (call) => call.route === "write",
    );
    expect(freezeCallIndex).toBeGreaterThanOrEqual(0);
    expect(
      actionCalls
        .slice(0, freezeCallIndex)
        .some((call) => call.route === "list"),
    ).toBe(false);
    await waitFor(() =>
      expect(freeze.getAttribute("aria-checked")).toBe("true"),
    );
    shippedRead.resolve();
    await within(detail).findByText("Shipped copy.");
  });

  it("does not finish a first Remove after the same person signs out and back in", async () => {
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
        outcome: "live",
        skillId: "copy-new",
        version: "gone-v1",
      });
    };
    const harness = mountBuiltInPage(shell, true, "admin");
    const originalSignIn: ChosenSignIn = {
      identityGeneration: 1,
      accountGeneration: 1,
      sessionFamily: "first-session",
      userId: SIGNED_IN_USER,
    };
    const replacementSignIn: ChosenSignIn = {
      identityGeneration: 2,
      accountGeneration: 1,
      sessionFamily: "second-session",
      userId: SIGNED_IN_USER,
    };
    let activeSignIn = originalSignIn;
    vi.spyOn(harness.auth, "chosenSignIn").mockImplementation(
      () => activeSignIn,
    );
    vi.spyOn(harness.auth, "signInCurrent").mockImplementation(
      (chosen) =>
        chosen.identityGeneration === activeSignIn.identityGeneration &&
        chosen.accountGeneration === activeSignIn.accountGeneration &&
        chosen.sessionFamily === activeSignIn.sessionFamily &&
        chosen.userId === activeSignIn.userId,
    );
    const user = userEvent.setup();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-new");
    await user.click(within(detail).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });
    const releaseAdopt = shell.hold("write");
    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));

    act(() =>
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
        shareableTeams: [],
        subscriptionStatus: null,
      }),
    );
    activeSignIn = replacementSignIn;
    signInAsPerson(harness, shell);
    expect(harness.auth.signInCurrent(originalSignIn)).toBe(false);
    expect(harness.auth.signInCurrent(replacementSignIn)).toBe(true);
    releaseAdopt();

    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(shell.writes().map((operation) => operation.kind)).toEqual([
      "adopt",
    ]);
  });

  it.each([
    ["after the displayed list refreshes", true],
    ["while the newer version is still absent from the displayed list", false],
  ] as const)(
    "does not write when a fresh Skills read finds a newer following version %s",
    async (_scenario, refreshDisplayedList) => {
      const following = listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v1" },
        shared: "marker-v1",
        frozen: true,
        inUse: null,
        waiting: [],
      });
      const shell = shellWith(following);
      const v2 = listedSkill({
        skillId: "copy-new",
        builtIn: { name: "traycer-new", settled: "marker-v2" },
        shared: "marker-v2",
        frozen: true,
        inUse: null,
        waiting: [],
      });
      shell.onWrite = (operation) => {
        if (operation.kind === "adopt") {
          shell.skills = [v2];
          return answered({
            outcome: "adopted",
            skillId: "copy-new",
            version: "marker-v2",
          });
        }
        if (operation.kind === "delete") {
          if (operation.base === "marker-v1")
            return {
              status: 409,
              body: {
                outcome: "stale",
                skillId: "copy-new",
                version: "marker-v2",
              },
            };
          shell.skills = [];
          shell.deleted = [
            deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" }),
          ];
          return answered({
            outcome: "live",
            skillId: "copy-new",
            version: "gone-v3",
          });
        }
        throw new Error("Unexpected built-in write.");
      };
      const harness = mountBuiltInPage(shell, true, "admin");
      const user = userEvent.setup();
      await openBuiltIn(user);
      const detail = await openShippedSkill(user, "traycer-new");
      expect(await within(detail).findByText("Follows Traycer")).toBeTruthy();
      await user.click(within(detail).getByRole("button", { name: "More" }));
      await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
      const confirmation = await screen.findByRole("dialog", {
        name: "Remove traycer-new?",
      });

      const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
      shell.skills = [v2];
      if (refreshDisplayedList) {
        await act(async () => {
          await harness.queryClient.invalidateQueries({
            queryKey: listKey,
            exact: true,
          });
        });
        await waitFor(() =>
          expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
            status: "success",
            data: {
              skills: [expect.objectContaining({ shared: "marker-v2" })],
            },
          }),
        );
      } else {
        expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
          data: {
            skills: [expect.objectContaining({ shared: "marker-v1" })],
          },
        });
      }
      expect(screen.getByRole("dialog", { name: "Remove traycer-new?" })).toBe(
        confirmation,
      );

      const listReadsBeforeRemove = shell.callsTo("list").length;
      const releaseList = shell.hold("list");
      try {
        await user.click(
          within(confirmation).getByRole("button", { name: "Remove" }),
        );
        await waitFor(() =>
          expect(shell.callsTo("list")).toHaveLength(listReadsBeforeRemove + 1),
        );
        expect(
          screen.queryByText("This changed while you were looking."),
        ).toBeNull();
        expect(
          screen.getByRole("dialog", { name: "Remove traycer-new?" }),
        ).toBe(confirmation);
      } finally {
        releaseList();
      }

      expect(
        await screen.findByText("This changed while you were looking."),
      ).toBeTruthy();
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      expect(shell.writes()).toEqual([]);
      expect(
        screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
      ).toBeNull();
      expect(screen.getByRole("dialog", { name: "traycer-new" })).toBe(detail);
      expect(within(detail).getByText("Follows Traycer")).toBeTruthy();
      expect(screen.queryByLabelText("Deleted skills")).toBeNull();
    },
  );

  it("does not remove a frozen following copy when a wait appears after Remove opens", async () => {
    const following = listedSkill({
      skillId: "copy-new",
      builtIn: { name: "traycer-new", settled: "marker-v1" },
      shared: "marker-v1",
      frozen: true,
      inUse: null,
      waiting: [],
    });
    const shell = shellWith(following);
    shell.onWrite = (operation) => {
      if (operation.kind === "delete") {
        shell.skills = [];
        shell.deleted = [
          deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" }),
        ];
        return answered({
          outcome: "live",
          skillId: "copy-new",
          version: "gone-v3",
        });
      }
      throw new Error("Unexpected built-in write.");
    };
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-new");
    expect(await within(detail).findByText("Follows Traycer")).toBeTruthy();
    await user.click(within(detail).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    const listReadsBeforeChange = shell.callsTo("list").length;

    shell.skills = [
      {
        ...following,
        waiting: [waitingChange({ version: "wait-v2", name: "traycer-new" })],
      },
    ];
    expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
      data: {
        skills: [expect.objectContaining({ shared: "marker-v1", waiting: [] })],
      },
    });

    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    expect(
      await screen.findByText("This changed while you were looking."),
    ).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(shell.callsTo("list").length).toBeGreaterThan(listReadsBeforeChange);
    expect(shell.writes()).toEqual([]);
    expect(
      screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
    ).toBeNull();
    expect(screen.getByRole("dialog", { name: "traycer-new" })).toBe(detail);
  });

  it("does not adopt a catalog-only name that appeared as a following copy before Remove", async () => {
    const shell = shellWith();
    const following = listedSkill({
      skillId: "copy-new",
      builtIn: { name: "traycer-new", settled: "marker-v1" },
      shared: "marker-v1",
      frozen: true,
      inUse: null,
      waiting: [],
    });
    const adopted = listedSkill({
      ...following,
      builtIn: { name: "traycer-new", settled: "marker-v2" },
      shared: "marker-v2",
    });
    shell.onWrite = (operation) => {
      if (operation.kind === "adopt") {
        shell.skills = [adopted];
        return answered({
          outcome: "adopted",
          skillId: "copy-new",
          version: "marker-v2",
        });
      }
      if (operation.kind === "delete") {
        shell.skills = [];
        shell.deleted = [
          deletedBuiltIn({ skillId: "copy-new", name: "traycer-new" }),
        ];
        return answered({
          outcome: "live",
          skillId: "copy-new",
          version: "gone-v3",
        });
      }
      throw new Error("Unexpected built-in write.");
    };
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-new");
    await user.click(within(detail).getByRole("button", { name: "More" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-new?",
    });
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    await waitFor(() =>
      expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
        status: "success",
        data: { skills: [] },
      }),
    );
    const listReadsBeforeChange = shell.callsTo("list").length;

    shell.skills = [following];
    expect(harness.queryClient.getQueryState(listKey)).toMatchObject({
      data: { skills: [] },
    });

    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    expect(
      await screen.findByText("This changed while you were looking."),
    ).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(shell.callsTo("list").length).toBeGreaterThan(listReadsBeforeChange);
    expect(shell.writes()).toEqual([]);
    expect(
      screen.queryByRole("dialog", { name: "Remove traycer-new?" }),
    ).toBeNull();
    expect(screen.getByRole("dialog", { name: "traycer-new" })).toBe(detail);
  });

  it("reuses the open dialog's version read after returning from History", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.histories.set("copy-changed", [
      historyVersion({ version: "copy-v2", reason: "Current copy" }),
    ]);
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    await openBuiltIn(user);
    const detail = await openShippedSkill(user, "traycer-changed");
    await within(detail).findByText("Changed copy.");
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const versionReads = shell
      .callsTo("version")
      .filter((call) => call.body.version === "copy-v2").length;
    expect(versionReads).toBe(1);

    await user.click(within(detail).getByRole("tab", { name: "History" }));
    expect(
      await within(detail).findByRole("button", { name: /Current/ }),
    ).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const readsBeforeReturning = shell
      .callsTo("version")
      .filter((call) => call.body.version === "copy-v2").length;
    await user.click(within(detail).getByRole("tab", { name: "Skill" }));
    await within(detail).findByText("Changed copy.");
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    expect(
      shell
        .callsTo("version")
        .filter((call) => call.body.version === "copy-v2"),
    ).toHaveLength(readsBeforeReturning);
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
        outcome: "live",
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
    expect(shell.writes()[1]).toEqual({
      kind: "delete",
      skillId: "copy-new",
      base: "copy-new-v1",
      reason: "Removed",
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
    const harness = mountBuiltInPage(shell, false, "editor");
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
    expect(harness.queryClient.isMutating()).toBe(1);
    releaseWrite();

    await waitFor(() => {
      expect(shell.writes().map((operation) => operation.kind)).toEqual([
        "adopt",
        "delete",
      ]);
      expect(harness.queryClient.isMutating()).toBe(0);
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
      expect(shell.writes().slice(1)).toEqual([
        {
          kind: "delete",
          skillId: "copy-changed",
          base: "restored-v1",
          reason: "Removed",
        },
      ]);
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

  it.each<{
    readonly change: string;
    readonly fields: Partial<ListedSkill>;
    readonly expected: { readonly shared: string; readonly settled: string };
  }>([
    {
      change: "marker",
      fields: { builtIn: { name: "traycer-changed", settled: "marker-v2" } },
      expected: { shared: "copy-v2", settled: "marker-v2" },
    },
    {
      change: "base",
      fields: { shared: "copy-v3" },
      expected: { shared: "copy-v3", settled: "settled-v1" },
    },
  ])(
    "refuses a Reset whose $change changed while its confirmation was open",
    async ({ fields, expected }) => {
      const shell = shellWith(changedSkill(undefined));
      shell.addVersion(
        "copy-v3",
        { "SKILL.md": "Changed copy, newer.\n" },
        { name: "traycer-changed" },
      );
      const harness = mountBuiltInPage(shell, true, "admin");
      const user = userEvent.setup();
      const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
      await openBuiltIn(user);
      const dialog = await openShippedSkill(user, "traycer-changed");
      await user.click(within(dialog).getByRole("button", { name: "More" }));
      await user.click(await screen.findByRole("menuitem", { name: "Reset" }));
      const confirmation = await screen.findByRole("dialog", {
        name: "Reset traycer-changed?",
      });

      shell.skills = [changedSkill(fields)];
      const refreshed = whenQueryState(harness, listKey, () => {
        const state = harness.queryClient.getQueryState<SkillList | null>(
          listKey,
        );
        const skill = state?.data?.skills.find(
          (entry) => entry.skillId === "copy-changed",
        );
        return (
          state?.fetchStatus === "idle" &&
          skill?.shared === expected.shared &&
          skill.builtIn?.settled === expected.settled
        );
      });
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await refreshed;
      expect(
        screen.getByRole("dialog", { name: "Reset traycer-changed?" }),
      ).toBeTruthy();

      await user.click(
        within(confirmation).getByRole("button", { name: "Reset" }),
      );

      expect(
        await screen.findByText("This changed while you were looking."),
      ).toBeTruthy();
      expect(
        screen.queryByRole("dialog", { name: "Reset traycer-changed?" }),
      ).toBeNull();
      expect(shell.writes().map((operation) => operation.kind)).not.toContain(
        "restore",
      );
    },
  );

  it("closes a changed built-in's detail when Deleted is refused and recovers its row through Retry", async () => {
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    await openBuiltIn(user);
    await openShippedSkill(user, "traycer-changed");

    shell.failing.set("deleted", {
      kind: "answered",
      status: 403,
      text: JSON.stringify({ code: "environment_action_forbidden" }),
    });
    const refused = whenQueryState(harness, deletedKey, () => {
      const state = harness.queryClient.getQueryState(deletedKey);
      return state?.fetchStatus === "idle" && state.data === null;
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await refused;
    });

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "traycer-changed" }),
    ).toBeNull();
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry.hasAttribute("disabled")).toBe(false);

    shell.failing.delete("deleted");
    const recovered = whenQueryState(harness, deletedKey, () => {
      const state = harness.queryClient.getQueryState(deletedKey);
      return state?.fetchStatus === "idle" && Array.isArray(state.data);
    });
    await user.click(retry);
    await recovered;
    expect(
      await screen.findByRole("button", { name: /^traycer-changed/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't read Acme's skills.")).toBeNull();
  });

  it("keeps a changed built-in's detail open when Deleted fails to answer", async () => {
    const shell = shellWith(changedSkill(undefined));
    const harness = mountBuiltInPage(shell, true, "admin");
    const user = userEvent.setup();
    const deletedKey = skillStoreQueryKeys.deleted(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
    );
    await openBuiltIn(user);
    await openShippedSkill(user, "traycer-changed");

    shell.failing.set("deleted", { kind: "no_response" });
    const failed = whenQueryState(harness, deletedKey, () => {
      const state = harness.queryClient.getQueryState(deletedKey);
      return state?.fetchStatus === "idle" && state.status === "error";
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await failed;
    });

    expect(
      screen.getByRole("dialog", { name: "traycer-changed" }),
    ).toBeTruthy();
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

  it("keeps the shipped row after a member's first-action Remove awaits approval", async () => {
    const shell = shellWith();
    const removal = waitingChange({
      version: "copy-new-remove-v1",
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
          frozen: true,
          reviewer: false,
          inUse: null,
          waiting: [removal],
        }),
      ];
      return answered({
        outcome: "waiting",
        skillId: "copy-new",
        version: removal.version,
      });
    };
    const harness = mountBuiltInPage(shell, false, "editor");
    const user = userEvent.setup();
    await openBuiltIn(user);
    await screen.findByRole("button", { name: /^traycer-new/ });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.deleted(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.status,
      ).toBe("success");
    });
    const releaseDeleted = shell.hold("deleted");
    try {
      const detail = await openShippedSkill(user, "traycer-new");
      await user.click(within(detail).getByRole("button", { name: "More" }));
      await user.click(await screen.findByRole("menuitem", { name: "Remove" }));

      await waitFor(() => expect(shell.writes()).toHaveLength(2));
      await waitFor(() => expect(shell.callsTo("deleted")).toHaveLength(2));
      expect(shell.writes()[1]).toEqual({
        kind: "delete",
        skillId: "copy-new",
        base: "copy-new-v1",
        reason: "Removed",
      });
      expect(await screen.findByText("Sent for approval")).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const strip = await screen.findByRole("region", {
        name: "Needs approval",
      });
      expect(
        screen
          .getByRole("tab", { name: "Built-in", hidden: true })
          .getAttribute("aria-selected"),
      ).toBe("true");
      expect(
        within(strip).getByRole("button", { name: "traycer-new" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: /traycer-new.*The current shipped instructions\./,
        }),
      ).toBeTruthy();
    } finally {
      releaseDeleted();
    }
  });

  it("removes an unfrozen built-in live and moves it to Deleted", async () => {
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
        outcome: "live",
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

    await findNotice("Removed");
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^traycer-changed/ }),
      ).toBeNull(),
    );
    await waitFor(() => {
      expect(
        screen
          .getByRole("tab", { name: /^Deleted/, hidden: true })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    expect(
      (await screen.findByLabelText("Deleted skills")).textContent,
    ).toContain("traycer-changed");
  });

  it("lets a reviewer remove a still-changed built-in and follows the live result to Deleted", async () => {
    const shell = shellWith(changedSkill(undefined));
    shell.onWrite = () => {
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
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const confirmation = await screen.findByRole("dialog", {
      name: "Remove traycer-changed?",
    });

    await user.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );

    await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));
    expect(shell.callsTo("write")[0]?.body).toEqual({
      caller: { as: "person", environmentId: ENVIRONMENT_ID },
      operation: {
        kind: "delete",
        skillId: "copy-changed",
        base: "copy-v2",
        reason: "Removed",
      },
    });
    expect(await screen.findByText("Removed")).toBeTruthy();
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
