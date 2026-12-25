import { CornerUpLeft, File, UserRound, UsersRound } from "lucide-react";
import type { ReactElement } from "react";
import { isSubsequence } from "@traycer/protocol/utils/text/fuzzy";
import type {
  BrowserTabMentionEntry,
  EpicChatMentionEntry,
  EpicMentionEntry,
  EpicTerminalMentionEntry,
  MentionAttachment,
  MentionPreview,
  MentionSuggestionEntry,
  WorkspaceEntry,
} from "@/lib/composer/types";
import { basenameOfPath } from "@/lib/path";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  GithubMentionRepository,
  GithubMentionRow,
  GithubMentionSection,
} from "@traycer/protocol/host/mention-schemas";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { mentionAttachmentFromSuggestion } from "./attachments";
import {
  githubMentionAttachmentFromRow,
  githubMentionCategoryIcon,
  githubMentionPreview,
  githubMentionReference,
  githubMentionRowIcon,
  githubMentionRowTrailing,
} from "./github-mention-display";
import {
  githubMentionEntryId,
  parseGithubReferenceQuery,
} from "./github-mention-rows";
import { isDefaultGithubMentionHost } from "@traycer/protocol/common/github-mention-host";
import {
  NO_STEP_CHROME_CAPABILITY,
  type MentionStepChromeCapability,
} from "./step-chrome";
import {
  artifactsIcon,
  browserTabCategoryIcon,
  descriptionForSuggestion,
  detailForSuggestion,
  epicIcon,
  botCategoryIcon,
  folderIcon,
  gitIcon,
  hostCategoryIcon,
  iconForSuggestion,
  MENU_ICON_CLASS,
  previewForSuggestion,
  terminalCategoryIcon,
  threadCategoryIcon,
  workerCategoryIcon,
  worktreeIcon,
} from "./mention-entry-display";
import {
  rankRootSearchEntries,
  type RankedRootSearch,
} from "./root-search-ranking";
import { taskMentionQueryForRequest } from "./task-mention-helpers";

/**
 * One step's menu rows plus the ranked root search's real-match count
 * (null when the list is not a ranked root search - empty query, or a
 * provider step). Same shape the ranking itself returns.
 */
export type MentionStepEntries = RankedRootSearch;

const EMPTY_MENU_ENTRIES: ReadonlyArray<MentionMenuEntry> = [];
const EMPTY_WORKSPACE_REQUESTS: ReadonlyArray<MentionWorkspaceRequest> = [];
const EMPTY_EPIC_REQUESTS: ReadonlyArray<MentionEpicRequest> = [];

export type MentionProviderId =
  | "hosts"
  | "files"
  | "folders"
  | "worktree"
  | "git"
  | "pull-requests"
  | "issues"
  | "epic"
  | "members"
  | "bots"
  | "threads"
  | "workers"
  | "browser-tab"
  | "terminals"
  | "artifacts";

export interface MentionMenuCopy {
  readonly header: string;
  readonly empty: string;
}

export type MentionFlowStep =
  | { readonly kind: "root" }
  | {
      readonly kind: "provider";
      readonly providerId: MentionProviderId;
      readonly stepId: string;
      readonly workspacePath: string | null;
    };

export type MentionMenuAction =
  | {
      readonly kind: "navigate";
      readonly step: MentionFlowStep;
      readonly clearQuery?: boolean;
    }
  | { readonly kind: "back" }
  | {
      readonly kind: "mention-user";
      readonly userId: string;
      readonly label: string;
    }
  | { readonly kind: "complete"; readonly mention: MentionAttachment }
  /**
   * A tab on another host: attach snapshot context (text line + screenshot)
   * rather than a mention the agent could try to drive.
   */
  | {
      readonly kind: "attach-tab-preview";
      readonly entry: BrowserTabMentionEntry;
    }
  /**
   * Acts in the picker and inserts nothing: the picker stays open on its
   * step, with its text.
   */
  | { readonly kind: "run"; readonly run: () => void };

export interface MentionMenuEntry {
  readonly id: string;
  /**
   * A short, never-truncated segment rendered ahead of `label` - the PR/issue
   * `#4917`. It is separate from `label` rather than prefixed onto it because
   * the two truncate differently: the number is the row's identity and must
   * survive at any width, while the title is what gives way.
   *
   * `null` for every row that has no such identity segment.
   */
  readonly labelPrefix: string | null;
  readonly label: string;
  readonly detail: string;
  readonly description: string;
  /**
   * Text the row is findable by at root but never renders - the source
   * matcher's fields that no visible segment carries (a PR/issue author's
   * login). The root ranker searches this beside the visible fields so a row
   * a SOURCE matched can always be re-matched client-side: a row that only
   * survives in the appended, unmatched tail does not gate the zero-match
   * dismissal, and a source match the ranker could not reproduce closed the
   * picker over a row it was showing.
   */
  readonly searchText: string | null;
  /**
   * Non-null renders the row inert: visible and focusable for continuity,
   * but not committable, with this text as the screen-reader's why. The one
   * producer today is a held row set standing in for a changed filter's
   * still-searching answer - see `GithubMentionSectionContext.rowsHeld`.
   */
  readonly disabledReason: string | null;
  readonly icon: ReactElement;
  readonly action: MentionMenuAction;
  /**
   * Last-activity timestamp rendered at the row's trailing edge (compact
   * relative form, static per render - menu rows do not tick). Null for rows
   * with no meaningful activity clock: files and categories, terminals
   * (whose `updatedAt` is really a start time), and ARCHIVED Agents - the
   * record clock is a mutation clock that the archive write itself bumps, so
   * an archived row's time would always read as the archive action, not the
   * Agent's real activity.
   */
  readonly updatedAt: number | null;
  /**
   * Renders the row's "Archived" badge. A flag rather than text baked into
   * `detail` so the badge can be a styled element and never truncates away
   * with the detail string.
   */
  readonly archived: boolean;
  /**
   * Renders the row's dormant Moon glyph - a browser tab whose backing
   * runtime is not currently attached (see `BrowserTabMentionEntry.dormant`).
   * Set only for `browser-tab` rows; every other kind is always `false`.
   * Purely a display/ranking hint - the row stays fully mentionable, since
   * `page.attachTab` auto-wakes a dormant session before leasing it.
   */
  readonly dormant: boolean;
  /**
   * Full, untruncated preview content for the side preview panel. `null` for
   * `Back` and category-navigate rows, which have nothing to preview.
   */
  readonly preview: MentionPreview | null;
}

export type WorkspacePathMentionMethod =
  | "workspace.mentionFiles"
  | "workspace.mentionFolders"
  | "workspace.mentionWorktrees";

export type WorkspaceGitMentionMethod =
  | "workspace.mentionGitRoot"
  | "workspace.mentionGitBranches"
  | "workspace.mentionGitCommits";

export type WorkspaceMentionMethod =
  | WorkspacePathMentionMethod
  | WorkspaceGitMentionMethod;

export type EpicMentionMethod =
  | "epic.mentionEpics"
  | "epic.mentionSpecs"
  | "epic.mentionTickets"
  | "epic.mentionStories"
  | "epic.mentionReviews"
  | "epic.mentionArtifacts";

export type EpicArtifactMentionMethod = Exclude<
  EpicMentionMethod,
  "epic.mentionEpics"
>;

type WorkspacePathMentionRequestParams = RequestOfMethod<
  HostRpcRegistry,
  "workspace.mentionFiles"
>;

type WorkspaceSearchPathsRequestParams = RequestOfMethod<
  HostRpcRegistry,
  "workspace.searchPaths"
>;

type WorkspaceGitMentionRequestParams = RequestOfMethod<
  HostRpcRegistry,
  "workspace.mentionGitRoot"
>;

type EpicEntityMentionRequestParams = RequestOfMethod<
  HostRpcRegistry,
  "epic.mentionEpics"
>;

type EpicArtifactMentionRequestParams = RequestOfMethod<
  HostRpcRegistry,
  "epic.mentionSpecs"
>;

/**
 * Scoped file/folder search over ONE Epic-attached root. Emitted (instead of
 * the legacy raw-root `workspace.mentionFiles`/`mentionFolders`) only for roots
 * demonstrably attached to the current Epic on this host. `suggestionKind` says
 * which result kind the reconstruction keeps; `root` is the known, already
 * authorized root the reconstruction joins against.
 */
export interface MentionSearchPathsRequest {
  readonly method: "workspace.searchPaths";
  readonly params: WorkspaceSearchPathsRequestParams;
  readonly suggestionKind: "file" | "folder";
  readonly root: string;
}

export type MentionWorkspaceRequest =
  | {
      readonly method: WorkspacePathMentionMethod;
      readonly params: WorkspacePathMentionRequestParams;
    }
  | {
      readonly method: WorkspaceGitMentionMethod;
      readonly params: WorkspaceGitMentionRequestParams;
    }
  | MentionSearchPathsRequest;

export type MentionEpicRequest =
  | {
      readonly method: "epic.mentionEpics";
      readonly params: EpicEntityMentionRequestParams;
    }
  | {
      readonly method: EpicArtifactMentionMethod;
      readonly params: EpicArtifactMentionRequestParams;
    };

export interface ComposerMentionProviderContext {
  readonly roots: ReadonlyArray<string>;
  readonly query: string;
  readonly limit: number;
  readonly workspaceEntries: ReadonlyArray<WorkspaceEntry>;
  readonly epicEntries: ReadonlyArray<EpicMentionEntry>;
  readonly currentEpicId: string | null;
  readonly teamMembers: ReadonlyArray<{
    readonly userId: string | null;
    readonly displayName: string;
    readonly handle: string;
    readonly email: string;
  }>;
  /**
   * The open Task's bots as its Bots tab lists them, less the composer's own
   * bot.
   */
  readonly botEntries: ReadonlyArray<EpicChatMentionEntry>;
  /**
   * `botEntries` in the person's Bots order, for the Bots page while nothing
   * is typed in it; `null` while no order is served, where the page lists
   * `botEntries`. A search, here or from the root, ranks `botEntries`.
   */
  readonly botPageEntries: ReadonlyArray<EpicChatMentionEntry> | null;
  /**
   * The open Task's threads as its Bots tab lists them, less the composer's
   * own chat.
   */
  readonly threadEntries: ReadonlyArray<EpicChatMentionEntry>;
  /**
   * Every other chat of the open Task the composer may mention: its workers,
   * and any bot or thread `botEntries` and `threadEntries` leave out (an
   * archived one, a thread not yet written in). Found by root search only.
   */
  readonly unlistedChatEntries: ReadonlyArray<EpicChatMentionEntry>;
  /** The `unlistedChatEntries` that are neither a bot nor a thread. */
  readonly workerEntries: ReadonlyArray<EpicChatMentionEntry>;
  /** Every plain terminal the open Task's Terminals panel lists. */
  readonly terminalEntries: ReadonlyArray<EpicTerminalMentionEntry>;
  /**
   * Every attachable browser tab across every browser session, sourced live
   * from `useMaybeBrowserSessionsContext()` and then filtered to sessions
   * whose `hostId` matches the chat's own host - the context itself is bound
   * to the canvas host, which is not necessarily the chat's host (see
   * `BrowserTabMentionEntry`).
   */
  readonly browserTabEntries: ReadonlyArray<BrowserTabMentionEntry>;
  /**
   * The subset of `roots` demonstrably attached to `currentEpicId` on this
   * host (a binding running dir or resolved workspace folder). File/folder
   * mentions for these roots use the scoped `workspace.searchPaths`; roots
   * outside this set (global folders, or any root when there is no current
   * Epic) keep the legacy raw-root RPC so a suggestion never disappears.
   */
  readonly epicAttachedRoots: ReadonlySet<string>;
  /** PR/issue rows for the CURRENT step, already merged, filtered and ranked. */
  readonly github: GithubMentionProviderContext;
  /**
   * Row id → when the user last picked it from the menu, for the rows picked
   * recently enough to earn the root search's recency nudge. Read off the
   * composer's target host's bucket (`mention-pick-memory-store`).
   */
  readonly recentPicks: ReadonlyMap<string, number>;
  /**
   * This task's artifact rows the serving computer's title search matched for
   * `query`, by row id, at their place in its answer. The root search counts
   * them as matched and keeps them in that order. Empty where the task reads
   * its own artifacts, or while the answer is for an earlier query.
   */
  readonly titleSearchRanks: ReadonlyMap<string, number>;
  /**
   * How many hosts the Hosts category would list. Their rows come from the
   * host directory and `useHostMentionEntries` builds them; the registry only
   * needs the count to offer the category in its place in the root list.
   */
  readonly hostCount: number;
}

/**
 * One provider's root-search row: the menu entry plus the full path when the
 * row names one. The registry turns these into ranking candidates; see
 * `RootSearchCandidate.path` for why the path travels separately.
 */
export interface RootSearchRow {
  readonly entry: MentionMenuEntry;
  readonly path: string | null;
  /** See `RootSearchCandidate.serverRank`. */
  readonly serverRank: number | null;
}

/**
 * One section's rows as the picker should show them right now. The hook owns
 * which rows these are - at root they are cache-only (root search never hits
 * the network), inside a section they are the catalog merged with the live
 * search - so the provider renders one list and never has to know which.
 */
export interface GithubMentionSectionContext {
  readonly rows: ReadonlyArray<GithubMentionRow>;
  /**
   * True while `rows` is a previous filter's answer held on screen so a
   * funnel change does not flash the list away while the search for the new
   * filter runs. Held rows render but must not be committable: the funnel
   * already claims the NEW filter, and inserting a row that filter never
   * matched would act on a claim the list is not making. The row entries
   * carry a `disabledReason` while this is true.
   */
  readonly rowsHeld: boolean;
  /**
   * The repositories the host resolved from this scope's folders, or `null`
   * while no answer exists yet.
   *
   * The list rather than a `singleRepositoryScope` flag, because how a row
   * must name its repository is not a yes/no: one repository prints no name at
   * all, and two repositories that share a name have to print the owner as
   * well. See `githubRepositoryQualification`.
   *
   * Null is NOT an empty list: `[]` is the host's authoritative "these folders
   * hold no GitHub repo", while null means the collision question has no
   * answer - the live search can put rows on screen before any catalog
   * resolves, and qualification under that ignorance prints `owner/repo`
   * rather than trusting a fact nobody has stated.
   */
  readonly repositories: ReadonlyArray<GithubMentionRepository> | null;
}

export interface GithubMentionProviderContext {
  readonly pullRequests: GithubMentionSectionContext;
  readonly issues: GithubMentionSectionContext;
  /**
   * Whether the bound host advertised BOTH mention methods at handshake.
   *
   * `mention.githubCatalog` / `mention.githubSearch` are optional (non-floor)
   * RPCs, so a host predating them negotiates them away rather than failing
   * the handshake. Without this gate the two categories stay selectable
   * against such a host and render permanently empty - the RPC rejects, the
   * rejection is deliberately swallowed into the section's degraded state, and
   * the user is left with a category that looks broken rather than absent.
   *
   * Fails closed via `useHostSupportsMethod`, so the categories stay hidden
   * until a manifest positively proves both methods present.
   */
  readonly supported: boolean;
  /** Sampled once per build so every row's relative age agrees. */
  readonly now: number;
}

export const EMPTY_GITHUB_SECTION_CONTEXT: GithubMentionSectionContext = {
  rows: [],
  rowsHeld: false,
  repositories: null,
};

export const ROOT_MENTION_STEP: MentionFlowStep = { kind: "root" };

export abstract class ComposerMentionProvider {
  abstract readonly id: MentionProviderId;
  /**
   * The category's place in the root list, lowest first. Bots, team members,
   * artifacts and tasks lead: they are what a message in a task most often
   * points at, and the last categories in the list sit below the menu's fold.
   */
  abstract readonly rootOrder: number;
  protected abstract readonly label: string;
  protected abstract readonly description: string;

  abstract rootEntry(
    context: ComposerMentionProviderContext,
  ): MentionMenuEntry | null;

  rootSearchEntries(
    _context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return EMPTY_MENU_ENTRIES;
  }

  /**
   * The root-search rows with the ranking fact a rendered row does not carry:
   * the full path, for providers whose rows name one. The default is
   * `rootSearchEntries` with no path; the file and folder providers override
   * it, since their rows rank on the path the host ranked them on.
   */
  rootSearchRows(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<RootSearchRow> {
    return this.rootSearchEntries(context).map((entry) => ({
      entry,
      path: null,
      serverRank: null,
    }));
  }

  rootWorkspaceRequests(
    _context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    return EMPTY_WORKSPACE_REQUESTS;
  }

  workspaceRequests(
    _step: MentionFlowStep,
    _context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    return EMPTY_WORKSPACE_REQUESTS;
  }

  rootEpicRequests(
    _context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionEpicRequest> {
    return EMPTY_EPIC_REQUESTS;
  }

  epicRequests(
    _step: MentionFlowStep,
    _context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionEpicRequest> {
    return EMPTY_EPIC_REQUESTS;
  }

  abstract stepEntries(
    step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry>;

  menuCopy(_step: MentionFlowStep): MentionMenuCopy {
    return {
      header: this.label,
      empty: `No matching ${this.label.toLowerCase()}`,
    };
  }

  /**
   * The STATIC half of the step's chrome: which affordances this step has at
   * all. Live values (a refetch closure, whether it is in flight, the host's
   * freshness stamp) cannot come from here - this registry is a hook-free
   * module singleton - and are published into the picker store instead. See
   * `step-chrome.ts`.
   */
  stepChromeCapability(_step: MentionFlowStep): MentionStepChromeCapability {
    return NO_STEP_CHROME_CAPABILITY;
  }

  protected providerStep(stepId: string, workspacePath: string | null) {
    return {
      kind: "provider" as const,
      providerId: this.id,
      stepId,
      workspacePath,
    };
  }
}

/**
 * The **Hosts** category. Only its root row is built here; the host rows, and
 * the category's root-search row, come from `useHostMentionEntries`.
 */
class HostMentionProvider extends ComposerMentionProvider {
  readonly id = "hosts" as const;
  readonly rootOrder = 4;
  protected readonly label = "Hosts";
  protected readonly description = "Hosts";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.hostCount === 0) return null;
    return providerEntry({
      id: "provider:hosts",
      label: this.label,
      description: this.description,
      icon: hostCategoryIcon(),
      step: this.providerStep("root", null),
    });
  }

  stepEntries(): ReadonlyArray<MentionMenuEntry> {
    return EMPTY_MENU_ENTRIES;
  }
}

class FileMentionProvider extends ComposerMentionProvider {
  readonly id = "files" as const;
  readonly rootOrder = 10;
  protected readonly label = "Files";
  protected readonly description = "Files in a folder";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.roots.length === 0) return null;
    return providerEntry({
      id: "provider:files",
      label: this.label,
      description: this.description,
      icon: fileIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return this.rootSearchRows(context).map((row) => row.entry);
  }

  rootSearchRows(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<RootSearchRow> {
    return pathSearchRows(context, "file");
  }

  rootWorkspaceRequests(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    return workspacePathOrSearchRequests(
      context,
      "workspace.mentionFiles",
      "file",
    );
  }

  workspaceRequests(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    return this.rootWorkspaceRequests(context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [
      backEntry("Mentions"),
      ...context.workspaceEntries.flatMap((entry) =>
        entry.kind === "file" ? suggestionEntry(entry) : [],
      ),
    ];
  }
}

class FolderMentionProvider extends ComposerMentionProvider {
  readonly id = "folders" as const;
  readonly rootOrder = 20;
  protected readonly label = "Folders";
  protected readonly description = "Linked folders";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.roots.length === 0) return null;
    return providerEntry({
      id: "provider:folders",
      label: this.label,
      description: this.description,
      icon: folderIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return this.rootSearchRows(context).map((row) => row.entry);
  }

  rootSearchRows(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<RootSearchRow> {
    return pathSearchRows(context, "folder");
  }

  rootWorkspaceRequests(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    return workspacePathOrSearchRequests(
      context,
      "workspace.mentionFolders",
      "folder",
    );
  }

  workspaceRequests(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    return this.rootWorkspaceRequests(context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [
      backEntry("Mentions"),
      ...context.workspaceEntries.flatMap((entry) =>
        entry.kind === "folder" ? suggestionEntry(entry) : [],
      ),
    ];
  }
}

class WorktreeMentionProvider extends ComposerMentionProvider {
  readonly id = "worktree" as const;
  readonly rootOrder = 25;
  protected readonly label = "Worktrees";
  protected readonly description = "Git worktrees";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.roots.length === 0) return null;
    return providerEntry({
      id: "provider:worktree",
      label: this.label,
      description: this.description,
      icon: worktreeIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return context.workspaceEntries.flatMap((entry) =>
      entry.kind === "worktree" ? suggestionEntry(entry) : [],
    );
  }

  rootWorkspaceRequests(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    if (context.roots.length === 0) return EMPTY_WORKSPACE_REQUESTS;
    // Worktrees are directory-context mentions, not file/folder path search, so
    // they stay on the legacy raw-root RPC.
    return [
      legacyPathRequestForRoots(
        context,
        [...context.roots],
        "workspace.mentionWorktrees",
      ),
    ];
  }

  workspaceRequests(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    return this.rootWorkspaceRequests(context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [
      backEntry("Mentions"),
      ...context.workspaceEntries.flatMap((entry) =>
        entry.kind === "worktree" ? suggestionEntry(entry) : [],
      ),
    ];
  }
}

class GitMentionProvider extends ComposerMentionProvider {
  readonly id = "git" as const;
  readonly rootOrder = 30;
  protected readonly label = "Git";
  protected readonly description = "Branches, commits, changes";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.roots.length === 0) return null;
    return providerEntry({
      id: "provider:git",
      label: this.label,
      description: this.description,
      icon: gitIcon(),
      step:
        context.roots.length > 1
          ? this.providerStep("workspaces", null)
          : this.providerStep("root", context.roots[0] ?? null),
    });
  }

  workspaceRequests(
    step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    if (step.kind !== "provider") return EMPTY_WORKSPACE_REQUESTS;
    if (step.stepId === "workspaces") return EMPTY_WORKSPACE_REQUESTS;
    if (step.workspacePath === null) return EMPTY_WORKSPACE_REQUESTS;
    return [
      workspaceGitRequest(
        context,
        gitMethodForStep(step.stepId),
        step.workspacePath,
      ),
    ];
  }

  stepEntries(
    step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    if (step.kind !== "provider") return EMPTY_MENU_ENTRIES;
    if (step.stepId === "workspaces") {
      return [
        backEntry("Mentions"),
        ...context.roots.map((root) =>
          navigateEntry({
            id: `git-workspace:${root}`,
            label: basenameOfPath(root) || root,
            detail: "",
            description: root,
            icon: folderIcon(),
            step: this.providerStep("root", root),
          }),
        ),
      ];
    }

    if (step.stepId === "root") {
      return [
        backEntry("Mentions"),
        ...context.workspaceEntries.flatMap((entry) =>
          entry.kind === "git" ? suggestionEntry(entry) : [],
        ),
        navigateEntry({
          id: "git-step:branches",
          label: "Diff against branch...",
          detail: "",
          description: "Branches",
          icon: gitIcon(),
          step: this.providerStep("branches", step.workspacePath),
        }),
        navigateEntry({
          id: "git-step:commits",
          label: "Diff against commit...",
          detail: "",
          description: "Commits",
          icon: gitIcon(),
          step: this.providerStep("commits", step.workspacePath),
        }),
      ];
    }

    return [
      backEntry("Git"),
      ...context.workspaceEntries.flatMap((entry) =>
        entry.kind === "git" ? suggestionEntry(entry) : [],
      ),
    ];
  }

  menuCopy(step: MentionFlowStep): MentionMenuCopy {
    if (step.kind !== "provider") return super.menuCopy(step);
    if (step.stepId === "workspaces") {
      return { header: "Choose folder", empty: "No attached folders" };
    }
    if (step.stepId === "branches") {
      return { header: "Branches", empty: "No matching branches" };
    }
    if (step.stepId === "commits") {
      return { header: "Commits", empty: "No matching commits" };
    }
    return { header: "Git", empty: "No matching git context" };
  }
}

class EpicMentionProvider extends ComposerMentionProvider {
  readonly id = "epic" as const;
  readonly rootOrder = 3;
  protected readonly label = "Task";
  protected readonly description = "Accessible tasks";

  rootEntry(_context: ComposerMentionProviderContext): MentionMenuEntry | null {
    return providerEntry({
      id: "provider:epic",
      label: this.label,
      description: this.description,
      icon: epicIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return context.epicEntries.flatMap((entry) =>
      entry.kind === "epic" ? suggestionEntry(entry) : [],
    );
  }

  rootEpicRequests(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionEpicRequest> {
    return [epicTaskRequest(context)];
  }

  epicRequests(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionEpicRequest> {
    return this.rootEpicRequests(context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [
      backEntry("Mentions"),
      ...context.epicEntries.flatMap((entry) =>
        entry.kind === "epic" ? suggestionEntry(entry) : [],
      ),
    ];
  }

  menuCopy(_step: MentionFlowStep): MentionMenuCopy {
    return { header: "Tasks", empty: "No matching tasks" };
  }
}

class TeamMemberMentionProvider extends ComposerMentionProvider {
  readonly id = "members" as const;
  readonly rootOrder = 1;
  protected readonly label = "Team members";
  protected readonly description = "People on this team";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (
      context.currentEpicId === null ||
      !context.teamMembers.some((member) => member.userId !== null)
    )
      return null;
    return providerEntry({
      id: "provider:members",
      label: this.label,
      description: this.description,
      icon: <UsersRound className={MENU_ICON_CLASS} />,
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    if (context.currentEpicId === null) return [];
    const query = context.query.trim().toLowerCase();
    const seen = new Set<string>();
    return context.teamMembers
      .flatMap<MentionMenuEntry>((member) => {
        const { userId, displayName, handle, email } = member;
        if (userId === null || seen.has(userId)) return [];
        if (
          ![displayName, handle, email].some((value) =>
            value.toLowerCase().includes(query),
          )
        )
          return [];
        seen.add(userId);
        return [
          {
            id: `user:${userId}`,
            labelPrefix: null,
            label: displayName,
            detail: handle || email,
            description: handle ? email : "",
            searchText: null,
            disabledReason: null,
            icon: <UserRound className={MENU_ICON_CLASS} />,
            action: { kind: "mention-user", userId, label: displayName },
            updatedAt: null,
            archived: false,
            dormant: false,
            preview: null,
          },
        ];
      })
      .slice(0, context.limit);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [backEntry("Mentions"), ...this.rootSearchEntries(context)];
  }
}

/**
 * The **Bots** category: the open Task's bots, named and ordered as its Bots
 * tab lists them, the composer's own chat left out; the page with nothing
 * typed in it follows the person's Bots order. A bot is a chat of the Task,
 * so a row inserts the same chat mention a Workers row does. No category
 * while there is no bot to offer.
 */
class TaskBotMentionProvider extends ComposerMentionProvider {
  readonly id = "bots" as const;
  readonly rootOrder = 0;
  protected readonly label = "Bots";
  protected readonly description = "Task bots";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.currentEpicId === null || context.botEntries.length === 0)
      return null;
    return providerEntry({
      id: "provider:bots",
      label: this.label,
      description: this.description,
      icon: botCategoryIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return listedSuggestionEntries(context.botEntries, context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    const unfiltered = context.query.trim().length === 0;
    return [
      backEntry("Mentions"),
      ...listedSuggestionEntries(
        unfiltered && context.botPageEntries !== null
          ? context.botPageEntries
          : context.botEntries,
        context,
      ),
    ];
  }

  menuCopy(_step: MentionFlowStep): MentionMenuCopy {
    return { header: "Bots", empty: "No bots available" };
  }
}

/**
 * The **Threads** category: the open Task's threads, grouped under their bot
 * and newest first as its Bots tab lists them, the composer's own chat
 * left out. A thread is a chat of the Task, so a row inserts the same chat
 * mention a Workers row does.
 */
class TaskThreadMentionProvider extends ComposerMentionProvider {
  readonly id = "threads" as const;
  readonly rootOrder = 43;
  protected readonly label = "Threads";
  protected readonly description = "Task threads";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.currentEpicId === null || context.threadEntries.length === 0)
      return null;
    return providerEntry({
      id: "provider:threads",
      label: this.label,
      description: this.description,
      icon: threadCategoryIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return listedSuggestionEntries(context.threadEntries, context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [
      backEntry("Mentions"),
      ...listedSuggestionEntries(context.threadEntries, context),
    ];
  }

  menuCopy(_step: MentionFlowStep): MentionMenuCopy {
    return { header: "Threads", empty: "No threads available" };
  }
}

/**
 * The **Workers** category: the open Task's workers. Root search also finds,
 * through this provider, the bots and threads no category lists (an archived
 * one, a thread not yet written in), so they stay mentionable by name without
 * being called workers. No category while there is no worker to offer.
 */
class WorkerMentionProvider extends ComposerMentionProvider {
  readonly id = "workers" as const;
  readonly rootOrder = 45;
  protected readonly label = "Workers";
  protected readonly description = "Task workers";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.workerEntries.length === 0) return null;
    return providerEntry({
      id: "provider:workers",
      label: this.label,
      description: this.description,
      icon: workerCategoryIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return rankedChatSuggestionEntries(context.unlistedChatEntries, context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [
      backEntry("Mentions"),
      ...rankedChatSuggestionEntries(context.workerEntries, context),
    ];
  }

  menuCopy(_step: MentionFlowStep): MentionMenuCopy {
    return { header: "Workers", empty: "No workers available" };
  }
}

/**
 * The one **Browser** category. Lists every attachable tab across every
 * browser session on the chat's host, flat (no per-session grouping) - the
 * design calls for one drill-in list, title plus url subtitle, ranked with
 * the co-located tab first. No `stepChromeCapability`: the source is a live
 * React context subscription, not a request the picker has to refresh.
 */
class BrowserTabMentionProvider extends ComposerMentionProvider {
  readonly id = "browser-tab" as const;
  readonly rootOrder = 47;
  protected readonly label = "Browser";
  protected readonly description = "Browser tabs";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.browserTabEntries.length === 0) return null;
    return providerEntry({
      id: "provider:browser-tab",
      label: this.label,
      description: this.description,
      icon: browserTabCategoryIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return browserTabSuggestionEntries(context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [backEntry("Mentions"), ...browserTabSuggestionEntries(context)];
  }

  menuCopy(_step: MentionFlowStep): MentionMenuCopy {
    return { header: "Browser tabs", empty: "No browser tabs available" };
  }
}

/**
 * Plain interactive terminals in the open Task - the shells themselves, not
 * Agents reached through one. A category of their own because a chat can be
 * messaged and a terminal can only be read, so listing them among the chats
 * would imply an inbox that does not exist.
 *
 * Its rows mirror the Task's Terminals panel one-to-one (same host rows, same
 * visibility rule), so a terminal is mentionable exactly while it is listed.
 */
class TerminalMentionProvider extends ComposerMentionProvider {
  readonly id = "terminals" as const;
  readonly rootOrder = 48;
  protected readonly label = "Terminals";
  protected readonly description = "Task terminals";

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (context.currentEpicId === null) return null;
    return providerEntry({
      id: "provider:terminals",
      label: this.label,
      description: this.description,
      icon: terminalCategoryIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    if (context.currentEpicId === null) return EMPTY_MENU_ENTRIES;
    return terminalSuggestionEntries(context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [backEntry("Mentions"), ...terminalSuggestionEntries(context)];
  }

  menuCopy(_step: MentionFlowStep): MentionMenuCopy {
    return { header: "Terminals", empty: "No terminals available" };
  }
}

/**
 * The host answers the four markdown kinds one method each, and every other
 * kind (html, canvas, file) through `epic.mentionArtifacts`. The picker asks
 * all five and merges the rows into its one Artifacts list.
 */
const EPIC_ARTIFACT_MENTION_METHODS: ReadonlyArray<EpicArtifactMentionMethod> =
  [
    "epic.mentionSpecs",
    "epic.mentionTickets",
    "epic.mentionStories",
    "epic.mentionReviews",
    "epic.mentionArtifacts",
  ];

export function isArtifactMentionStep(step: MentionFlowStep): boolean {
  return step.kind === "provider" && step.providerId === "artifacts";
}

/**
 * The one Artifacts category. Covers every artifact kind, matching the
 * sidebar's single "Artifacts" grouping.
 */
class ArtifactMentionProvider extends ComposerMentionProvider {
  readonly id = "artifacts" as const;
  readonly rootOrder = 2;
  protected readonly label = "Artifacts";
  protected readonly description = "Task artifacts";

  rootEntry(_context: ComposerMentionProviderContext): MentionMenuEntry | null {
    return providerEntry({
      id: "provider:artifacts",
      label: this.label,
      description: this.description,
      icon: artifactsIcon(),
      step: this.providerStep("root", null),
    });
  }

  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return context.epicEntries.flatMap((entry) =>
      entry.kind === "epic-artifact" ? suggestionEntry(entry) : [],
    );
  }

  rootSearchRows(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<RootSearchRow> {
    return this.rootSearchEntries(context).map((entry) => ({
      entry,
      path: null,
      serverRank: context.titleSearchRanks.get(entry.id) ?? null,
    }));
  }

  rootEpicRequests(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionEpicRequest> {
    return EPIC_ARTIFACT_MENTION_METHODS.map((method) =>
      epicRequest(context, method),
    );
  }

  epicRequests(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionEpicRequest> {
    return this.rootEpicRequests(context);
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [
      backEntry("Mentions"),
      ...context.epicEntries.flatMap((entry) =>
        entry.kind === "epic-artifact" ? suggestionEntry(entry) : [],
      ),
    ];
  }

  menuCopy(_step: MentionFlowStep): MentionMenuCopy {
    return {
      header: "Artifacts",
      empty: "No artifacts available",
    };
  }

  // Artifacts have always rendered a refresh button; until now it re-set the
  // step it was already on, which `setStep` early-returns from, so it spun for
  // its minimum visible time and refetched nothing. The capability is declared
  // here and `useMentionItems` publishes the real `refetch`.
  stepChromeCapability(step: MentionFlowStep): MentionStepChromeCapability {
    if (!isArtifactMentionStep(step)) return NO_STEP_CHROME_CAPABILITY;
    return { refresh: true, freshness: false, filter: false };
  }
}

/**
 * The screen-reader's why for a held row. The visible chrome already carries
 * the state (the `Searching GitHub…` row below the list); this is the same
 * fact for the row itself, where "Disabled." alone would read as a mystery.
 */
export const GITHUB_MENTION_HELD_ROWS_DISABLED_REASON =
  "Showing the previous filter's results while GitHub answers the current one.";

/**
 * The two repo-flavoured mention categories. Structurally identical - only the
 * row vocabulary and the filter presets differ - so they share one class and
 * differ by `section`.
 *
 * Gated on `roots.length > 0` exactly like Files/Folders/Git, which makes the
 * epic-less landing composer a first-class case: it has attached folders, so
 * it gets both sections, scoped to those folders' repos.
 *
 * The categories appear even when the attached folders have no GitHub remote.
 * Hiding them would make the feature undiscoverable for precisely the users
 * who need to learn why it is empty; the section explains itself inside.
 */
class GithubMentionProvider extends ComposerMentionProvider {
  readonly id: MentionProviderId;
  readonly rootOrder: number;
  protected readonly label: string;
  protected readonly description: string;
  private readonly section: GithubMentionSection;
  private readonly emptyCopy: string;
  private readonly resolveLabel: string;

  constructor(section: GithubMentionSection) {
    super();
    this.section = section;
    const isPullRequests = section === "pull-requests";
    this.id = isPullRequests ? "pull-requests" : "issues";
    // After Git's 30: repo-flavoured context belongs beside it.
    this.rootOrder = isPullRequests ? 32 : 34;
    this.label = isPullRequests ? "Pull requests" : "Issues";
    this.description = isPullRequests
      ? "Repository pull requests"
      : "Repository issues";
    this.emptyCopy = isPullRequests
      ? "No matching pull requests"
      : "No matching issues";
    this.resolveLabel = isPullRequests
      ? "Resolve in Pull requests..."
      : "Resolve in Issues...";
  }

  rootEntry(context: ComposerMentionProviderContext): MentionMenuEntry | null {
    if (!this.available(context)) return null;
    return providerEntry({
      id: `provider:${this.id}`,
      label: this.label,
      description: this.description,
      icon: githubMentionCategoryIcon(this.section),
      step: this.providerStep("root", null),
    });
  }

  private available(context: ComposerMentionProviderContext): boolean {
    return githubMentionCategoryAvailable(
      context.github.supported,
      context.roots.length,
    );
  }

  /**
   * Root search is served from the warmed cache only - no GitHub call per
   * keystroke at root - plus, for a reference-shaped query, a row that drills
   * into this section with the query intact. That row is what keeps a `#4917`
   * the cache does not hold from dead-ending: the section can still resolve it.
   */
  rootSearchEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    // Same gate as `rootEntry`. The flat root list is a SECOND way into these
    // rows, so a category hidden from the root menu but still answering root
    // search would be hidden in name only - and the reference-resolve row
    // would drill into a step that no host can serve.
    if (!this.available(context)) return [];
    return [
      ...this.rowEntries(context),
      ...this.referenceResolveEntries(context),
    ];
  }

  stepEntries(
    _step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return [backEntry("Mentions"), ...this.rowEntries(context)];
  }

  menuCopy(_step: MentionFlowStep): MentionMenuCopy {
    return { header: this.label, empty: this.emptyCopy };
  }

  stepChromeCapability(step: MentionFlowStep): MentionStepChromeCapability {
    if (step.kind !== "provider" || step.providerId !== this.id) {
      return NO_STEP_CHROME_CAPABILITY;
    }
    return { refresh: true, freshness: true, filter: true };
  }

  private sectionContext(
    context: ComposerMentionProviderContext,
  ): GithubMentionSectionContext {
    return this.section === "pull-requests"
      ? context.github.pullRequests
      : context.github.issues;
  }

  private rowEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    const section = this.sectionContext(context);
    // Held rows are the PREVIOUS filter's answer kept on screen while the
    // new filter's search runs; they stay visible for continuity but must
    // not be committable under the funnel's new claim.
    const disabledReason = section.rowsHeld
      ? GITHUB_MENTION_HELD_ROWS_DISABLED_REASON
      : null;
    return section.rows.map((row) =>
      githubRowEntry({
        row,
        section: this.section,
        repositories: section.repositories,
        now: context.github.now,
        disabledReason,
      }),
    );
  }

  private referenceResolveEntries(
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    // The same gate `rootEntry` applies, called rather than restated: an
    // unsupported host and a folderless composer both leave these rows
    // drilling into a section whose catalog query is disabled - a permanent
    // "Not yet fetched" beside a refresh button that can never fetch. The sole
    // caller already returns early when the provider is unavailable, so this
    // is the contract holding for the next one.
    if (!this.available(context)) return EMPTY_MENU_ENTRIES;
    const reference = parseGithubReferenceQuery(context.query);
    if (reference === null) return EMPTY_MENU_ENTRIES;
    // A pasted URL already says which section it belongs to; offering to
    // resolve a `/pull/` link under Issues would be an invitation to a dead end.
    if (reference.kind === "url" && reference.section !== this.section) {
      return EMPTY_MENU_ENTRIES;
    }
    return [
      navigateEntry({
        id: `github-resolve:${this.id}`,
        label: this.resolveLabel,
        detail: "",
        description: this.label,
        icon: githubMentionCategoryIcon(this.section),
        step: this.providerStep("root", null),
      }),
    ];
  }
}

function githubRowEntry(args: {
  readonly row: GithubMentionRow;
  readonly section: GithubMentionSection;
  readonly repositories: ReadonlyArray<GithubMentionRepository> | null;
  readonly now: number;
  readonly disabledReason: string | null;
}): MentionMenuEntry {
  const { row, section, repositories, now, disabledReason } = args;
  return {
    id: githubMentionEntryId(section, row),
    labelPrefix: `#${row.number}`,
    label: row.title,
    detail: githubMentionRowTrailing(row, repositories, now),
    description: githubMentionReference(row),
    // Every field `githubMentionMatchScore` matches is carried by a
    // searchable segment: number and reference by `labelPrefix` and
    // `description`, title by `label`, owner/repo by `detail` - and the
    // author only here, because no rendered segment shows the login.
    searchText: row.author?.login ?? null,
    disabledReason,
    // Null even though these rows DO have a last-activity clock: their age is
    // already composed into `detail` alongside the repository (`acme/web ·
    // 2h`), because the two only read correctly together. Filling the separate
    // time slot as well would render the age twice on the same row.
    updatedAt: null,
    archived: false,
    dormant: false,
    icon: githubMentionRowIcon(row),
    action: {
      kind: "complete",
      mention: githubMentionAttachmentFromRow(row, repositories),
    },
    preview: githubMentionPreview(row, now),
  };
}

/**
 * The string root ranking judges a query by.
 *
 * A pasted GitHub URL names one artifact exactly, and the section matcher
 * admits that row (`referenceMatchesRow` parses URLs) - but no entry field
 * carries the URL, so the ranker judged the exact row on strings that can
 * never contain it and let fuzzy matches on unrelated rows outrank it. The
 * URL rewrites to the `org/repo#123` reference form the row's `description`
 * leads with - host-prefixed off github.com, with the default-host check on
 * the FOLDED host, the same rule `referenceMatchesRow` applies to pasted
 * `https://GitHub.com/...` spellings. The other reference shapes already ARE
 * the strings rows carry, and prose queries pass through untouched.
 */
export function rootRankingQuery(query: string): string {
  const reference = parseGithubReferenceQuery(query);
  if (reference === null || reference.kind !== "url") return query;
  const base = `${reference.owner}/${reference.repo}#${reference.number}`;
  return isDefaultGithubMentionHost(reference.githubHost)
    ? base
    : `${reference.githubHost}/${base}`;
}

/**
 * Both conditions the GitHub categories need before they may appear at all:
 * folders to scope them to, and a host that actually serves the two mention
 * methods. Exported so the zero-match reference exemption in
 * `use-mention-items.ts` gates on the SAME predicate the provider does - a
 * hand-written twin there is how `@#123` once pinned the picker open over a
 * category that contributes no rows.
 */
export function githubMentionCategoryAvailable(
  supported: boolean,
  rootCount: number,
): boolean {
  return supported && rootCount > 0;
}

/** The GitHub section this step belongs to, or `null` for any other step. */
export function githubMentionSectionForStep(
  step: MentionFlowStep,
): GithubMentionSection | null {
  if (step.kind !== "provider") return null;
  if (step.providerId === "pull-requests") return "pull-requests";
  if (step.providerId === "issues") return "issues";
  return null;
}
class MentionProviderRegistry {
  private readonly providersById: ReadonlyMap<
    MentionProviderId,
    ComposerMentionProvider
  >;
  private readonly orderedProviders: ReadonlyArray<ComposerMentionProvider>;

  constructor(providers: ReadonlyArray<ComposerMentionProvider>) {
    this.orderedProviders = [...providers].toSorted(
      (left, right) => left.rootOrder - right.rootOrder,
    );
    this.providersById = new Map(
      this.orderedProviders.map((provider) => [provider.id, provider]),
    );
  }

  rootEntries(context: ComposerMentionProviderContext): MentionStepEntries {
    if (context.query.trim().length > 0) {
      return rankRootSearchEntries(
        this.orderedProviders.flatMap((provider) =>
          provider.rootSearchRows(context).map((row) => ({
            entry: row.entry,
            providerId: provider.id,
            path: row.path,
            pickedAt: context.recentPicks.get(row.entry.id) ?? null,
            serverRank: row.serverRank,
          })),
        ),
        // Sources match on the raw query - only the ranking string rewrites.
        rootRankingQuery(context.query),
      );
    }
    return {
      entries: this.orderedProviders.flatMap((provider) => {
        const entry = provider.rootEntry(context);
        return entry === null ? [] : [entry];
      }),
      matchedCount: null,
    };
  }

  entries(
    step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionMenuEntry> {
    return this.entriesWithMatches(step, context).entries;
  }

  /**
   * Entries plus the ranked root search's real-match count, for the one
   * consumer (the mention item hook) whose dismissal policy needs to know
   * whether anything actually matched - the entry list alone cannot say,
   * because unmatched-but-source-matched rows are appended, never dropped.
   */
  entriesWithMatches(
    step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): MentionStepEntries {
    if (step.kind === "root") return this.rootEntries(context);
    return {
      entries: this.provider(step.providerId).stepEntries(step, context),
      matchedCount: null,
    };
  }

  workspaceRequests(
    step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionWorkspaceRequest> {
    if (step.kind === "root") {
      if (context.query.trim().length === 0) return EMPTY_WORKSPACE_REQUESTS;
      return this.orderedProviders.flatMap((provider) =>
        provider.rootWorkspaceRequests(context),
      );
    }
    return this.provider(step.providerId).workspaceRequests(step, context);
  }

  epicRequests(
    step: MentionFlowStep,
    context: ComposerMentionProviderContext,
  ): ReadonlyArray<MentionEpicRequest> {
    if (step.kind === "root") {
      if (context.query.trim().length === 0) return EMPTY_EPIC_REQUESTS;
      return this.orderedProviders.flatMap((provider) =>
        provider.rootEpicRequests(context),
      );
    }
    return this.provider(step.providerId).epicRequests(step, context);
  }

  // A property, so the menu can take it as its copy unbound.
  readonly menuCopy = (step: MentionFlowStep): MentionMenuCopy => {
    if (step.kind === "root") {
      return { header: "Mentions", empty: "No matching mentions" };
    }
    return this.provider(step.providerId).menuCopy(step);
  };

  stepChromeCapability(step: MentionFlowStep): MentionStepChromeCapability {
    if (step.kind === "root") return NO_STEP_CHROME_CAPABILITY;
    return this.provider(step.providerId).stepChromeCapability(step);
  }

  provider(id: MentionProviderId): ComposerMentionProvider {
    const provider = this.providersById.get(id);
    if (provider === undefined) {
      throw new Error(`Mention provider not registered: ${id}`);
    }
    return provider;
  }
}

export const mentionProviderRegistry = new MentionProviderRegistry([
  new HostMentionProvider(),
  new FileMentionProvider(),
  new FolderMentionProvider(),
  new WorktreeMentionProvider(),
  new GitMentionProvider(),
  new GithubMentionProvider("pull-requests"),
  new GithubMentionProvider("issues"),
  new EpicMentionProvider(),
  new TaskBotMentionProvider(),
  new TeamMemberMentionProvider(),
  new TaskThreadMentionProvider(),
  new WorkerMentionProvider(),
  new BrowserTabMentionProvider(),
  new TerminalMentionProvider(),
  new ArtifactMentionProvider(),
]);

interface ProviderEntryArgs {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly icon: ReactElement;
  readonly step: MentionFlowStep;
}

interface NavigateEntryArgs extends ProviderEntryArgs {
  readonly detail: string;
}

function providerEntry(args: ProviderEntryArgs): MentionMenuEntry {
  return navigateEntry({ ...args, detail: "" });
}

function navigateEntry(args: NavigateEntryArgs): MentionMenuEntry {
  return {
    id: args.id,
    labelPrefix: null,
    label: args.label,
    detail: args.detail,
    description: args.description,
    searchText: null,
    disabledReason: null,
    icon: args.icon,
    action: { kind: "navigate", step: args.step },
    updatedAt: null,
    archived: false,
    dormant: false,
    preview: null,
  };
}

export function backEntry(description: string): MentionMenuEntry {
  return {
    id: "mention-back",
    labelPrefix: null,
    label: "Back",
    detail: "",
    description,
    searchText: null,
    disabledReason: null,
    icon: <CornerUpLeft className={MENU_ICON_CLASS} aria-hidden />,
    action: { kind: "back" },
    updatedAt: null,
    archived: false,
    dormant: false,
    preview: null,
  };
}

/**
 * The file or folder rows of the workspace lane, each with the path the host
 * ranked it on so the root search can rank it on the same text.
 */
function pathSearchRows(
  context: ComposerMentionProviderContext,
  kind: "file" | "folder",
): ReadonlyArray<RootSearchRow> {
  return context.workspaceEntries.flatMap((entry) =>
    entry.kind === kind
      ? suggestionEntry(entry).map((menuEntry) => ({
          entry: menuEntry,
          path: entry.relPath,
          serverRank: null,
        }))
      : [],
  );
}

function suggestionEntry(entry: MentionSuggestionEntry): MentionMenuEntry[] {
  const action = suggestionAction(entry);
  if (action === null) return [];
  // Agent rows are the only ones whose `updatedAt` approximates activity (it
  // bumps on streaming ticks); a terminal's is its start time, so terminals
  // keep a null clock and no badge semantics apply outside Agents. Archived
  // Agents get no time either: the record clock is bumped by the archive
  // write itself (and other metadata writes), so it would always claim the
  // archive action as "activity" - the badge alone tells their story.
  const isAgent = entry.kind === "epic-chat";
  return [
    {
      id: entry.id,
      labelPrefix: null,
      label: entry.label,
      detail: detailForSuggestion(entry),
      description: descriptionForSuggestion(entry),
      searchText: null,
      disabledReason: null,
      icon: iconForSuggestion(entry),
      action,
      updatedAt: isAgent && !entry.archived ? entry.updatedAt : null,
      archived: isAgent ? entry.archived : false,
      dormant: entry.kind === "browser-tab" && entry.dormant,
      preview: previewForSuggestion(entry),
    },
  ];
}

/**
 * A cross-host browser tab commits an attachment, not a mention; everything
 * else commits the mention its attachment builder produces.
 */
function suggestionAction(
  entry: MentionSuggestionEntry,
): MentionMenuAction | null {
  if (entry.kind === "browser-tab" && entry.contextOnly) {
    return { kind: "attach-tab-preview", entry };
  }
  const mention = mentionAttachmentFromSuggestion(entry);
  return mention === null ? null : { kind: "complete", mention };
}

/** The @-menu's rows for chats of the open task, in the order given. */
export function chatSuggestionEntries(
  entries: ReadonlyArray<EpicChatMentionEntry>,
): ReadonlyArray<MentionMenuEntry> {
  return entries.flatMap((entry) => suggestionEntry(entry));
}

function rankedChatSuggestionEntries(
  entries: ReadonlyArray<EpicChatMentionEntry>,
  context: ComposerMentionProviderContext,
): ReadonlyArray<MentionMenuEntry> {
  return rankAgentEntries(entries, context.query, context.limit).flatMap(
    (entry) => suggestionEntry(entry),
  );
}

/**
 * Rows the Task's panel already orders (Bots, Threads): best label match
 * first, and at equal match the panel's own order, so an empty query lists
 * them exactly as the panel does.
 */
function listedSuggestionEntries(
  entries: ReadonlyArray<EpicChatMentionEntry>,
  context: ComposerMentionProviderContext,
): ReadonlyArray<MentionMenuEntry> {
  if (context.currentEpicId === null) return EMPTY_MENU_ENTRIES;
  const normalizedQuery = context.query.trim().toLowerCase();
  return entries
    .flatMap((entry, index) => {
      const score = scoreLabelAndId(entry.label, entry.chatId, normalizedQuery);
      if (score === null) return [];
      return [{ entry, score, index }];
    })
    .toSorted((left, right) =>
      left.score === right.score
        ? left.index - right.index
        : left.score - right.score,
    )
    .slice(0, context.limit)
    .flatMap((item) => suggestionEntry(item.entry));
}

function terminalSuggestionEntries(
  context: ComposerMentionProviderContext,
): ReadonlyArray<MentionMenuEntry> {
  return rankByLabelAndId(
    context.terminalEntries,
    (entry) => entry.terminalId,
    context.query,
    context.limit,
  ).flatMap((entry) => suggestionEntry(entry));
}

function browserTabSuggestionEntries(
  context: ComposerMentionProviderContext,
): ReadonlyArray<MentionMenuEntry> {
  return rankBrowserTabEntries(
    context.browserTabEntries,
    context.query,
    context.limit,
  ).flatMap((entry) => suggestionEntry(entry));
}

/**
 * Browser-tab ranking: match quality first, then `coLocated` (see
 * `BrowserTabMentionEntry`'s doc for what that flag actually proxies), then
 * `dormant` as a late tiebreak demotion (mirrors how `rankAgentEntries`
 * demotes `archived` - a dormant tab never outranks a live one of equal
 * match quality and co-location, but never overrides either of those), then
 * session recency.
 */
function rankBrowserTabEntries(
  entries: ReadonlyArray<BrowserTabMentionEntry>,
  query: string,
  limit: number,
): ReadonlyArray<BrowserTabMentionEntry> {
  const normalizedQuery = query.trim().toLowerCase();
  return entries
    .flatMap((entry) => {
      const score = scoreBrowserTabEntry(entry, normalizedQuery);
      if (score === null) return [];
      return [{ entry, score }];
    })
    .toSorted((left, right) => {
      if (left.score !== right.score) return left.score - right.score;
      if (left.entry.coLocated !== right.entry.coLocated) {
        return left.entry.coLocated ? -1 : 1;
      }
      if (left.entry.dormant !== right.entry.dormant) {
        return left.entry.dormant ? 1 : -1;
      }
      return right.entry.lastActivityAt - left.entry.lastActivityAt;
    })
    .map((item) => item.entry)
    .slice(0, limit);
}

/** Root-search matches both the title and the url, per the design. */
function scoreBrowserTabEntry(
  entry: BrowserTabMentionEntry,
  normalizedQuery: string,
): number | null {
  if (normalizedQuery.length === 0) return 0;
  const label = entry.label.toLowerCase();
  const url = entry.url.toLowerCase();
  if (label === normalizedQuery || url === normalizedQuery) return 0;
  if (label.startsWith(normalizedQuery)) return 100;
  if (label.includes(normalizedQuery)) return 200;
  if (url.includes(normalizedQuery)) return 300;
  if (
    isSubsequence(normalizedQuery, label) ||
    isSubsequence(normalizedQuery, url)
  ) {
    return 400 + label.length;
  }
  return null;
}

/**
 * Agent-specific ranking: `rankByLabelAndId`'s match scoring, with
 * archived-ness slotted BETWEEN match quality and recency. An archived Agent
 * never outranks a live one of equal match quality, but archived-ness never
 * overrides relevance either - an archived exact/prefix hit still beats a
 * live substring hit. This provider-level order also feeds the root `@`
 * search as the candidates' input order, where the fuzzy pass breaks equal
 * scores by input index and the prefix/substring tiers are a stable resort -
 * so the same rule carries through there: demotion applies within a match
 * tier, never across tiers.
 *
 * The recency tie-break reads the record's `updatedAt`, which is a MUTATION
 * clock, not a pure activity clock: the archive write itself bumps it, as do
 * renames and other metadata writes. Among archived rows it therefore orders
 * by roughly "most recently archived/touched first" - accepted, since their
 * true pre-archive activity time is unrecoverable client-side (the archive
 * write overwrote it), and archive recency is a reasonable order for
 * archived rows. Their menu rows show no time label for the same reason.
 */
function rankAgentEntries(
  entries: ReadonlyArray<EpicChatMentionEntry>,
  query: string,
  limit: number,
): ReadonlyArray<EpicChatMentionEntry> {
  const normalizedQuery = query.trim().toLowerCase();
  return entries
    .flatMap((entry) => {
      const score = scoreLabelAndId(entry.label, entry.chatId, normalizedQuery);
      if (score === null) return [];
      return [{ entry, score }];
    })
    .toSorted((left, right) => {
      if (left.score !== right.score) return left.score - right.score;
      if (left.entry.archived !== right.entry.archived) {
        return left.entry.archived ? 1 : -1;
      }
      return right.entry.updatedAt - left.entry.updatedAt;
    })
    .map((item) => item.entry)
    .slice(0, limit);
}

interface RankableMentionEntry {
  readonly label: string;
  readonly updatedAt: number;
}

/**
 * Ranks the locally-sourced Task entries (Agents, terminals) the picker filters
 * itself rather than re-querying per keystroke: best label match first, ties
 * broken by recency. `recordId` supplies the durable id these rows can also be
 * addressed by, so pasting a raw id finds its row.
 */
function rankByLabelAndId<Entry extends RankableMentionEntry>(
  entries: ReadonlyArray<Entry>,
  recordId: (entry: Entry) => string,
  query: string,
  limit: number,
): ReadonlyArray<Entry> {
  const normalizedQuery = query.trim().toLowerCase();
  return entries
    .flatMap((entry) => {
      const score = scoreLabelAndId(
        entry.label,
        recordId(entry),
        normalizedQuery,
      );
      if (score === null) return [];
      return [{ entry, score }];
    })
    .toSorted((left, right) =>
      left.score === right.score
        ? right.entry.updatedAt - left.entry.updatedAt
        : left.score - right.score,
    )
    .map((item) => item.entry)
    .slice(0, limit);
}

/**
 * How well `normalizedQuery` (trimmed, lower case) names a row by its label
 * or durable id, lower being better; `null` when it does not.
 */
export function scoreLabelAndId(
  rawLabel: string,
  rawId: string,
  normalizedQuery: string,
): number | null {
  if (normalizedQuery.length === 0) return 0;
  const label = rawLabel.toLowerCase();
  const id = rawId.toLowerCase();
  if (label === normalizedQuery || id === normalizedQuery) return 0;
  if (label.startsWith(normalizedQuery)) return 100;
  if (label.includes(normalizedQuery)) return 200;
  if (id.includes(normalizedQuery)) return 300;
  if (
    isSubsequence(normalizedQuery, label) ||
    isSubsequence(normalizedQuery, id)
  ) {
    return 400 + label.length;
  }
  return null;
}

/**
 * Build the file/folder mention requests for the current roots, splitting them
 * between the scoped `workspace.searchPaths` (for roots attached to the current
 * Epic on this host) and the legacy raw-root RPC (for everything else, and for
 * all roots when there is no current Epic). A root that cannot be scoped always
 * falls back to legacy, so a suggestion is never dropped by scoping.
 */
function workspacePathOrSearchRequests(
  context: ComposerMentionProviderContext,
  legacyMethod: WorkspacePathMentionMethod,
  suggestionKind: "file" | "folder",
): ReadonlyArray<MentionWorkspaceRequest> {
  if (context.roots.length === 0) return EMPTY_WORKSPACE_REQUESTS;
  const epicId = context.currentEpicId;
  if (epicId === null) {
    return [
      legacyPathRequestForRoots(context, [...context.roots], legacyMethod),
    ];
  }

  const requests: MentionWorkspaceRequest[] = context.roots
    .filter((root) => context.epicAttachedRoots.has(root))
    .map((root) =>
      searchPathsMentionRequest(context, epicId, root, suggestionKind),
    );
  const legacyRoots = context.roots.filter(
    (root) => !context.epicAttachedRoots.has(root),
  );
  if (legacyRoots.length > 0) {
    requests.push(
      legacyPathRequestForRoots(context, legacyRoots, legacyMethod),
    );
  }
  return requests.length > 0 ? requests : EMPTY_WORKSPACE_REQUESTS;
}

function searchPathsMentionRequest(
  context: ComposerMentionProviderContext,
  epicId: string,
  root: string,
  suggestionKind: "file" | "folder",
): MentionSearchPathsRequest {
  return {
    method: "workspace.searchPaths",
    suggestionKind,
    root,
    params: {
      epicId,
      reference: { root },
      query: context.query.trim(),
      limit: context.limit,
      // Request exactly the kind this provider renders so the host spends the
      // whole limit on it (a folder mention is never starved by files).
      kinds: suggestionKind === "folder" ? "folders" : "files",
    },
  };
}

function legacyPathRequestForRoots(
  context: ComposerMentionProviderContext,
  roots: ReadonlyArray<string>,
  method: WorkspacePathMentionMethod,
): MentionWorkspaceRequest {
  return {
    method,
    params: {
      roots: [...roots],
      query: context.query.trim(),
      limit: context.limit,
    },
  };
}

function workspaceGitRequest(
  context: ComposerMentionProviderContext,
  method: WorkspaceGitMentionMethod,
  workspacePath: string,
): MentionWorkspaceRequest {
  return {
    method,
    params: {
      workspacePath,
      query: context.query.trim(),
      limit: context.limit,
    },
  };
}

function epicRequest(
  context: ComposerMentionProviderContext,
  method: EpicMentionMethod,
): MentionEpicRequest {
  return {
    method,
    params: {
      query: context.query.trim(),
      limit: context.limit,
    },
  };
}

function epicTaskRequest(
  context: ComposerMentionProviderContext,
): MentionEpicRequest {
  return {
    method: "epic.mentionEpics",
    params: {
      query: taskMentionQueryForRequest(context.query),
      limit: context.limit,
    },
  };
}

function gitMethodForStep(stepId: string): WorkspaceGitMentionMethod {
  if (stepId === "branches") return "workspace.mentionGitBranches";
  if (stepId === "commits") return "workspace.mentionGitCommits";
  return "workspace.mentionGitRoot";
}

function fileIcon(): ReactElement {
  return <File className={MENU_ICON_CLASS} aria-hidden />;
}
