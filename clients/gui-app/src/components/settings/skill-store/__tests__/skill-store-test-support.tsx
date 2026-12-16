import { Toaster, toast } from "sonner";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { vi } from "vitest";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import {
  mountTeamPage,
  poolSource,
  personalPoolSource,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { teamEnvironments } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { SkillsSidebarCount } from "@/components/settings/skill-store/skills-sidebar-count";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { stopHoldingDrawing } from "./diff-drawing-gate";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The agent whose tool call made a version, as the server names it for the
 * person. Each name is null where the person cannot open that chat or task.
 */
export type SavedByAgent = {
  readonly taskId: string;
  readonly chatId: string;
  readonly kind: "bot" | "worker" | "agent";
  readonly botChatId: string | null;
  readonly blockId: string;
  readonly name: string | null;
  readonly botName: string | null;
  readonly taskName: string | null;
};

/** The answers of `contract.md`, as the server sends them. */
export type Author = {
  readonly person: string | null;
  readonly bot: { readonly name: string | null } | null;
  readonly traycer?: boolean;
  /** Absent from a server that predates agents being recorded, read as null. */
  readonly agent?: SavedByAgent | null;
};

export type Place =
  | { readonly kind: "all_users" }
  | { readonly kind: "all_environments" }
  | { readonly kind: "environment" }
  | {
      readonly kind: "factory";
      readonly taskId: string;
      readonly name: string | null;
    }
  | {
      readonly kind: "bot";
      readonly chatId: string;
      readonly name: string | null;
    };

export type WaitingChange = {
  readonly version: string;
  readonly environment: {
    readonly kind: "team" | "user";
    readonly name: string | null;
  };
  readonly gone: boolean;
  readonly name: string;
  readonly by: Author;
  readonly reason: string;
  readonly at: number;
};

export type ListedSkill = {
  readonly skillId: string;
  readonly owner: {
    readonly kind: "team" | "user";
    readonly name: string | null;
  };
  readonly frozen: boolean;
  readonly reviewer: boolean;
  readonly shared: string | null;
  /** Set on this environment's copy of a skill Traycer ships; a server that predates built-ins leaves it out. */
  readonly builtIn?: { readonly name: string; readonly settled: string } | null;
  /** Set on a copy derived from a built-in under any name, to that built-in's id; a server that predates followed copies leaves it out. */
  readonly followsBuiltIn?: string | null;
  readonly inUse: {
    readonly version: string;
    readonly name: string;
    readonly description: string | null;
    readonly places: readonly Place[];
    readonly changedAt: number;
    readonly usedInstead: string | null;
  } | null;
  readonly waiting: readonly WaitingChange[];
};

export type DeletedSkill = {
  readonly skillId: string;
  readonly name: string;
  readonly deleted: {
    readonly version: string;
    readonly by: Author;
    readonly at: number;
  };
  readonly restore: string | null;
  readonly builtIn?: boolean;
};

export type HistoryVersion = {
  readonly version: string;
  readonly by: Author;
  readonly reason: string;
  readonly at: number;
  readonly shared: boolean;
  readonly settled:
    | { readonly took: "request"; readonly by: Author; readonly reason: string }
    | { readonly took: "nothing" }
    | null;
  /** For a change that waited: how the settling that ended its wait decided it. Absent from a server that predates the field. */
  readonly decided?: "accepted" | "declined" | null;
};

/** What a copied skill was drafted from, as History's answer sends it. */
export type SkillDerivation =
  | {
      readonly kind: "skill";
      readonly skillId: string;
      readonly version: string;
      readonly name: string | null;
    }
  | {
      readonly kind: "built_in";
      readonly name: string;
      readonly release: string;
    };

export type VersionAnswer = {
  readonly version: string;
  readonly name: string;
  readonly gone: boolean;
  readonly places: readonly Place[];
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  /** Absent when the server offers no widening. An empty list offers none either. */
  readonly wider?: readonly (
    | {
        readonly kind: "factory";
        readonly taskId: string;
        readonly name: string;
      }
    | { readonly kind: "environment" }
    | { readonly kind: "all_users" }
  )[];
};

export const ENVIRONMENT_ID = "env-a";
export const SIGNED_IN_USER = "user-me";

const MINUTE = 60_000;

/** An epoch-millisecond time `minutes` before now: a row's age reads "10m" for 10. */
export function minutesAgo(minutes: number): number {
  return Date.now() - minutes * MINUTE;
}

export const WHOLE_ENVIRONMENT: Place = { kind: "environment" };

export const NOBODY: Author = { person: null, bot: null, traycer: false };

export function byPerson(person: string): Author {
  return { person, bot: null, traycer: false };
}

export function byBot(name: string | null): Author {
  return { person: null, bot: { name }, traycer: false };
}

/**
 * A worker's save, named for a person who may open its chat: a worker called
 * `name` under the bot Scribe. Override only what a case is about; a null
 * `name` is a chat the person cannot open.
 */
export function byAgent(fields: Partial<SavedByAgent>): Author {
  const agent: SavedByAgent = {
    taskId: "task-1",
    chatId: "chat-worker",
    kind: "worker",
    botChatId: "chat-scribe",
    blockId: "block-1",
    name: "Reword steps",
    botName: "Scribe",
    taskName: "Release notes",
    ...fields,
  };
  return {
    person: null,
    bot: agent.botChatId === null ? null : { name: agent.botName },
    traycer: false,
    agent,
  };
}

/** Traycer's own text of a built-in. */
export const BY_TRAYCER: Author = { person: null, bot: null, traycer: true };

/** A skill with a copy in use here; override only what a case is about. */
export function listedSkill(
  fields: Partial<ListedSkill> & { readonly skillId: string },
): ListedSkill {
  return {
    owner: { kind: "team", name: "Acme" },
    frozen: false,
    reviewer: true,
    shared: `${fields.skillId}-v1`,
    builtIn: null,
    followsBuiltIn: null,
    inUse: {
      version: `${fields.skillId}-v1`,
      name: fields.skillId,
      description: null,
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(10),
      usedInstead: null,
    },
    waiting: [],
    ...fields,
  };
}

/** A change waiting on a skill, as the list sends it. */
export function waitingChange(
  fields: Partial<WaitingChange> & { readonly version: string },
): WaitingChange {
  return {
    environment: { kind: "team", name: "Acme" },
    gone: false,
    name: "changed",
    by: byBot("Scribe"),
    reason: "Tightened the steps.",
    at: minutesAgo(30),
    ...fields,
  };
}

export function deletedSkill(
  fields: Partial<DeletedSkill> & { readonly skillId: string },
): DeletedSkill {
  return {
    name: fields.skillId,
    deleted: {
      version: `${fields.skillId}-gone`,
      by: byPerson("Dana"),
      at: minutesAgo(60),
    },
    restore: `${fields.skillId}-v1`,
    builtIn: false,
    ...fields,
  };
}

export function historyVersion(
  fields: Partial<HistoryVersion> & { readonly version: string },
): HistoryVersion {
  return {
    by: byPerson("Dana"),
    reason: "Saved",
    at: minutesAgo(120),
    shared: true,
    settled: null,
    ...fields,
  };
}

/** A version's files by path; the text of each is what `files` answers for its fingerprint. */
export function versionOf(
  version: string,
  files: Readonly<Record<string, string>>,
  fields: Partial<VersionAnswer>,
): VersionAnswer {
  return {
    version,
    name: "skill",
    gone: false,
    places: [WHOLE_ENVIRONMENT],
    files: Object.entries(files).map(([path, text]) => ({
      path,
      sha256: fingerprintOf(text),
    })),
    ...fields,
  };
}

/** A stand-in for a file's sha-256: equal text has an equal fingerprint, as the store's has. */
export function fingerprintOf(text: string): string {
  return `sha-${text}`;
}

/** What the shell answers with: a status and the answer's text. */
export interface ShellAnswer {
  readonly status: number;
  readonly body: unknown;
}

export function answered(body: unknown): ShellAnswer {
  return { status: 200, body };
}

export interface ShellCall {
  readonly route: SkillsRoute;
  readonly body: Record<string, unknown>;
}

/**
 * The one shell call the Skills page makes, standing in for the server behind
 * it: the page's reads answer from the fields below, a write answers as
 * `onWrite` says, and every call is kept. A case moves the server on by
 * assigning to a field, and the page sees it at its next read.
 */
export class SkillStoreShell {
  readonly calls: ShellCall[] = [];
  skills: ListedSkill[] = [];
  reviewer = true;
  deleted: DeletedSkill[] = [];
  histories = new Map<string, HistoryVersion[]>();
  /** A skill with no entry answers History without saying what it was drafted from, as an older server does. */
  derivations = new Map<string, SkillDerivation>();
  versions = new Map<string, VersionAnswer>();
  /** `null` answers the route as the field holds it; a result answers instead of it. */
  failing = new Map<SkillsRoute, SkillsRequestResult>();
  /**
   * The environment a mount opened. A call for another fails the case.
   * Null when one shell serves more than one environment.
   */
  environmentId: string | null = null;
  onWrite: (operation: Record<string, unknown>) => ShellAnswer = () =>
    answered({ outcome: "live", skillId: "any", version: "any" });

  private readonly held = new Map<SkillsRoute, Promise<void>>();

  /** Holds every call to `route` unanswered until the returned function is called. */
  hold(route: SkillsRoute): () => void {
    const released = Promise.withResolvers<void>();
    this.held.set(route, released.promise);
    return () => {
      this.held.delete(route);
      released.resolve();
    };
  }

  request = async (
    route: SkillsRoute,
    body: object,
  ): Promise<SkillsRequestResult> => {
    const fields = recordOf(body);
    const caller = recordOf(fields.caller);
    if (
      this.environmentId !== null &&
      caller.environmentId !== this.environmentId
    ) {
      throw new Error(
        `Skills call was for ${String(caller.environmentId)}, not ${this.environmentId}.`,
      );
    }
    this.calls.push({ route, body: fields });
    await this.held.get(route);
    const failing = this.failing.get(route);
    if (failing !== undefined) return failing;
    const answer = this.answerTo(route, fields);
    return {
      kind: "answered",
      status: answer.status,
      text: answer.body === undefined ? null : JSON.stringify(answer.body),
    };
  };

  /** A version and the text of each of its files, as `version` and `files` answer for it. */
  addVersion(
    version: string,
    files: Readonly<Record<string, string>>,
    fields: Partial<VersionAnswer>,
  ): void {
    this.versions.set(version, versionOf(version, files, fields));
  }

  writes(): Record<string, unknown>[] {
    return this.calls
      .filter((call) => call.route === "write")
      .map((call) => recordOf(call.body.operation));
  }

  callsTo(route: SkillsRoute): ShellCall[] {
    return this.calls.filter((call) => call.route === route);
  }

  private answerTo(
    route: SkillsRoute,
    body: Record<string, unknown>,
  ): ShellAnswer {
    switch (route) {
      case "list":
        return answered({ skills: this.skills, reviewer: this.reviewer });
      case "deleted":
        return answered({ skills: this.deleted });
      case "history": {
        const skillId = String(body.skillId);
        const derivedFrom = this.derivations.get(skillId);
        return answered({
          ...(derivedFrom === undefined ? {} : { derivedFrom }),
          versions: this.histories.get(skillId) ?? [],
        });
      }
      case "version": {
        const found = this.versions.get(String(body.version));
        return found === undefined
          ? { status: 404, body: { code: "skill_version_not_found" } }
          : answered(found);
      }
      case "files": {
        const wanted = Array.isArray(body.sha256) ? body.sha256 : [];
        return answered({
          files: wanted.map((sha) => ({
            sha256: String(sha),
            content: btoa(String(sha).replace(/^sha-/, "")),
          })),
        });
      }
      case "write":
        return this.onWrite(recordOf(body.operation));
    }
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value));
}

export function signInAsPerson(
  harness: TeamPageHarness,
  shell: SkillStoreShell,
): void {
  vi.spyOn(harness.auth, "skillsRequest").mockImplementation(shell.request);
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: SIGNED_IN_USER,
      userName: "Me",
      email: "me@example.test",
    },
    contextMetadata: { userId: SIGNED_IN_USER, username: "me" },
  });
}

/**
 * Mounts the Skills entry's count as the settings sidebar draws it, for the
 * team whose settings are open.
 */
export function mountSidebarCount(shell: SkillStoreShell): void {
  const harness = mountTeamPage(poolSource("admin"), {});
  signInAsPerson(harness, shell);
  shell.environmentId = ENVIRONMENT_ID;
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: ENVIRONMENT_ID },
  });
  render(
    <harness.Wrapper>
      <SkillsSidebarCount />
    </harness.Wrapper>,
  );
}

export interface MountedSkillsPage {
  readonly shell: SkillStoreShell;
  readonly harness: TeamPageHarness;
}

/**
 * Mounts the Skills page for a team's environment (or a person's own) with
 * `shell` behind the one call the app makes to the server, as a person signed
 * in as {@link SIGNED_IN_USER}. A real sonner toaster shows the notices.
 */
export function mountSkillsPage(
  shell: SkillStoreShell,
  environment: "team" | "personal",
  role: "owner" | "admin" | "editor" | "viewer",
): MountedSkillsPage {
  return mountSkillsPageWithHandlers(shell, environment, role, {});
}

export function mountSkillsPageWithHandlers(
  shell: SkillStoreShell,
  environment: "team" | "personal",
  role: "owner" | "admin" | "editor" | "viewer",
  handlers: Parameters<typeof mountTeamPage>[1],
): MountedSkillsPage {
  const source =
    environment === "team" ? poolSource(role) : personalPoolSource();
  if (source.kind !== "pool") {
    throw new Error("The skills page mount is a pool environment.");
  }
  const harness = mountTeamPage(source, {
    ...handlers,
    "environment.list": () => teamEnvironments,
  });
  shell.environmentId = source.environmentId;
  signInAsPerson(harness, shell);
  render(
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <SkillsSettingsPage environmentId={source.environmentId} />
        <Toaster />
      </RunnerHostProvider>
    </harness.Wrapper>,
  );
  return { shell, harness };
}

/**
 * The lines the stand-in diff renderer was handed, by side: a line a file
 * lost, a line it gained. (`@pierre/diffs` paints into a shadow root on
 * workers, which jsdom cannot read, so a test file replaces only that
 * renderer with {@link DiffStandIn}.)
 */
export function diffLines(): {
  readonly removed: string[];
  readonly added: string[];
} {
  const lines = screen
    .getByTestId("diff-patch")
    .textContent.split("\n")
    .filter((line) => !line.startsWith("---") && !line.startsWith("+++"));
  return {
    removed: lines
      .filter((line) => line.startsWith("-"))
      .map((line) => line.slice(1)),
    added: lines
      .filter((line) => line.startsWith("+"))
      .map((line) => line.slice(1)),
  };
}

/** A level filter's button: its word, then how many skills it holds. */
export function levelPill(label: string, count: number): HTMLElement {
  return screen.getByRole("button", {
    name: new RegExp(`^${label}\\s*${String(count)}$`),
  });
}

/** One of the page's tabs with its number; at zero the tab draws none. */
export function pageTab(
  label: "Skills" | "Deleted",
  count: number,
): HTMLElement {
  return screen.getByRole("tab", {
    name: new RegExp(`^${label}\\s*${count === 0 ? "" : String(count)}$`),
  });
}

/** A skill's row in the list: its button, not the name on a strip line above it. */
export async function findListRow(name: string): Promise<HTMLElement> {
  // An open dialog hides the page behind it from assistive tech, not from the person.
  const buttons = await screen.findAllByRole("button", {
    name: new RegExp(`^${name}`),
    hidden: true,
  });
  const row = buttons.find(
    (button) => button.closest('[aria-label="Needs approval"]') === null,
  );
  if (row === undefined) throw new Error(`no row for ${name}`);
  return row;
}

function noticeShowing(title: string): HTMLElement | null {
  return (
    Array.from(
      document.querySelectorAll<HTMLElement>("[data-sonner-toast]"),
    ).find((notice) => within(notice).queryByText(title) !== null) ?? null
  );
}

/** The app's notice whose first line is `title`, once it is shown. */
export async function findNotice(title: string): Promise<HTMLElement> {
  return waitFor(() => {
    const notice = noticeShowing(title);
    if (notice === null) throw new Error(`no notice says ${title}`);
    return notice;
  });
}

/** Whether a notice with this first line is on the screen now. */
export function noticeIsShown(title: string): boolean {
  return noticeShowing(title) !== null;
}

/** Takes the mounted page down and gives the next test the same start. */
export function unmountSkillsPage(): void {
  stopHoldingDrawing();
  // The toaster's queue outlives a test; a notice left in it would answer the next test's question.
  toast.dismiss();
  cleanup();
  resetTeamPageHarness();
  useSettingsEnvironmentPickStore.setState({ pick: null });
}

/** What is typed in the search box. */
export function searchBoxText(): string {
  const box = screen.getByRole("searchbox", {
    name: "Search skills",
    hidden: true,
  });
  if (!(box instanceof HTMLInputElement)) throw new Error("not an input");
  return box.value;
}

/**
 * The opened skill's "Self-evolving | Frozen" control: a group of two
 * buttons, the pressed one being the skill's state.
 */
export function lockOf(dialog: HTMLElement): {
  readonly selfEvolving: HTMLElement;
  readonly frozen: HTMLElement;
} {
  const group = within(dialog).getByRole("group", {
    name: "Agents' changes",
  });
  return {
    selfEvolving: within(group).getByRole("button", { name: "Self-evolving" }),
    frozen: within(group).getByRole("button", { name: "Frozen" }),
  };
}

/** Which word of the opened skill's lock is pressed. */
export function lockState(dialog: HTMLElement): "self-evolving" | "frozen" {
  const { selfEvolving, frozen } = lockOf(dialog);
  if (frozen.getAttribute("aria-pressed") === "true") return "frozen";
  if (selfEvolving.getAttribute("aria-pressed") === "true")
    return "self-evolving";
  throw new Error("neither word of the lock is pressed");
}
