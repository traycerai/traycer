import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, vi } from "vitest";
import {
  requireViewingHostClient,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  SkillStoreShell,
  byBot,
  byPerson,
  deletedSkill,
  listedSkill,
  minutesAgo,
  mountSkillsPageWithHandlers,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type SkillMode,
} from "./skill-store-test-support";

export const RELEASE = "app-v1";
export const VIEWING_HOST = { ...reachableHost, hostId: "mock-remote" };
export const OLD_HOST = {
  ...reachableHost,
  hostId: "old-computer",
  hostLabel: "Old computer",
  enrolledByUserId: "user-me",
  lastReportedAt: Date.now(),
};
export const NEW_HOST = {
  ...reachableHost,
  hostId: "new-computer",
  hostLabel: "New computer",
  enrolledByUserId: "user-me",
  lastReportedAt: Date.now(),
};
export const FILED_BY_TRAYCER = {
  person: null,
  bot: null,
  traycer: true,
} as const;
export const SHIPPED = [
  {
    id: "traycer-new",
    name: "traycer-new",
    description: "The current shipped instructions.",
  },
  {
    id: "traycer-changed",
    name: "traycer-changed",
    description: "Shipped before it was changed.",
  },
  {
    id: "traycer-removed",
    name: "traycer-removed",
    description: "No longer shipped by this app.",
  },
];
export type BuiltInFile = { readonly path: string; readonly content: string };
export type BuiltInCatalogEntry = {
  readonly id?: string;
  readonly name: string;
  readonly description: string;
};
type BuiltInCatalogState = {
  readonly failed: boolean;
  readonly release: string;
  readonly skills: readonly BuiltInCatalogEntry[];
};
type BuiltInMountOptions = {
  /** The environment the page is for; a team's when left out. */
  readonly environment?: "team" | "personal";
  readonly hosts?: readonly (typeof VIEWING_HOST)[];
  readonly release?: string;
  readonly catalog?: BuiltInCatalogState;
  readonly listNotServed?: boolean;
  readonly unsupportedRequester?: "viewing";
  readonly failRead?: { enabled: boolean };
  readonly readBarrier?: Promise<void>;
  readonly readFiles?: (name: string) => BuiltInFile[];
  /** The id every read answers; the name asked for when left out. */
  readonly builtInId?: string;
};

export function builtInFiles(name: string): BuiltInFile[] {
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
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireViewingHostClient(),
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

export function changedSkill(
  fields: Partial<ListedSkill> | undefined,
): ListedSkill {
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
    },
    ...fields,
  });
}

export function ordinarySkill(waiting: ListedSkill["waiting"]): ListedSkill {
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
    },
    waiting,
  });
}

export function shellWith(...skills: ListedSkill[]): SkillStoreShell {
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

export function deletedBuiltIn(fields: {
  readonly skillId: string;
  readonly name: string;
}) {
  return { ...deletedSkill(fields), builtIn: true };
}

export function ordinaryRemovedSkill() {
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

export function setAdoptedCopy(
  shell: SkillStoreShell,
  adopted: {
    readonly name: string;
    readonly skillId: string;
    readonly version: string;
    readonly waiting: ListedSkill["waiting"];
    readonly frozen: boolean;
    readonly mode?: SkillMode;
  },
): void {
  shell.skills = [
    listedSkill({
      skillId: adopted.skillId,
      builtIn: { name: adopted.name, settled: adopted.version },
      shared: adopted.version,
      frozen: adopted.frozen,
      ...(adopted.mode === undefined ? {} : { mode: adopted.mode }),
      inUse: null,
      waiting: adopted.waiting,
    }),
  ];
}

export function mountBuiltInPage(
  shell: SkillStoreShell,
  reviewer: boolean,
  role: "owner" | "admin" | "editor" | "viewer",
): TeamPageHarness {
  return mountBuiltInPageWithOptions(shell, reviewer, role, {});
}

export function mountBuiltInPageWithOptions(
  shell: SkillStoreShell,
  reviewer: boolean,
  role: "owner" | "admin" | "editor" | "viewer",
  options: BuiltInMountOptions,
): TeamPageHarness {
  shell.reviewer = reviewer;
  let mountedHarness: TeamPageHarness | null = null;
  const environment = options.environment ?? "team";
  const mounted = mountSkillsPageWithHandlers(shell, environment, role, {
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
            skills: (options.catalog?.skills ?? SHIPPED).map((skill) => ({
              id: skill.id ?? options.builtInId ?? skill.name,
              name: skill.name,
              description: skill.description,
            })),
          };
    },
    "environment.builtInSkills.read": async ({ name }) => {
      await options.readBarrier;
      if (options.failRead?.enabled) throw new Error("Built-in read failed.");
      return name === "traycer-pending"
        ? { outcome: "not_found" }
        : {
            outcome: "read",
            id: options.builtInId ?? name,
            release: options.release ?? RELEASE,
            files: (options.readFiles ?? builtInFiles)(name),
          };
    },
  });
  mountedHarness = mounted.harness;
  return mounted.harness;
}

export function pendingRemovedShell(): SkillStoreShell {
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

export function hostQueryKey(harness: TeamPageHarness, method: string) {
  const query = harness.queryClient
    .getQueryCache()
    .getAll()
    .find((entry) => entry.queryKey.includes(method));
  if (query === undefined) throw new Error(`No host query for ${method}`);
  return query.queryKey;
}

export async function openShippedSkill(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  // The tab panel also reads "Skills" until its count arrives.
  const list = await screen.findByLabelText("Skills", {
    selector: "[aria-label]",
  });
  const rows = await within(list).findAllByRole("button", {
    name: new RegExp(
      `^(?:(?:A change is waiting|Traycer has an update)\\.\\s*)?${name}`,
    ),
  });
  const row = rows.at(-1);
  if (row === undefined) throw new Error(`No Built-in row for ${name}`);
  await user.click(row);
  return screen.findByRole("dialog", { name });
}

/** Answers the one question every Remove asks, with its button. */
export async function confirmRemoval(
  user: UserEvent,
  name: string,
): Promise<void> {
  const question = await screen.findByRole("dialog", {
    name: `Remove ${name}?`,
  });
  await user.click(within(question).getByRole("button", { name: "Remove" }));
}

/** Answers the Follow <source> again? confirmation dialog with its confirm button. */
export async function confirmFollowAgain(
  user: UserEvent,
  sourceName: string,
): Promise<void> {
  const question = await screen.findByRole("dialog", {
    name: `Follow ${sourceName} again?`,
  });
  await user.click(
    within(question).getByRole("button", { name: `Follow ${sourceName}` }),
  );
}

export async function openPendingBuiltIn(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  const panel = await screen.findByRole("tabpanel", { name: /^Skills/ });
  const row = await within(panel).findByRole("button", {
    name: new RegExp(`^A change is waiting\\..*${name}`),
  });
  await user.click(row);
  return screen.findByRole("dialog", { name });
}
