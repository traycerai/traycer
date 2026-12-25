import type {
  WorkspaceScripts,
  WorktreeBranch,
  WorktreeWorkspaceSummaryV15,
} from "@traycer/protocol/host/worktree-schemas";
import type { PreparedWorkspaceFolder } from "@traycer/protocol/host/epic/unary-schemas";
import { refuse, type SampleAnswers } from "../../../live/sample/host/answers";

const HOME = "/Users/sample";
const WORK = `${HOME}/work`;
const MINUTE = 60_000;

interface Repository {
  readonly owner: string;
  readonly repo: string;
  readonly uncommitted: number;
  readonly branches: readonly WorktreeBranch[];
  readonly worktrees: readonly {
    readonly path: string;
    readonly branch: string;
    readonly locked: boolean;
    readonly uncommitted: number;
  }[];
  scripts: WorkspaceScripts | null;
  prefix: WorktreeWorkspaceSummaryV15["repoBranchPrefix"];
}

const branch = (name: string, isRemoteOnly: boolean): WorktreeBranch => ({
  name,
  isCurrent: name === "main",
  isRemoteOnly,
});

/** The disk of the sample's computer, kept until the sample is closed. */
export function sampleFolders(): SampleAnswers {
  const folders = new Set([
    "/Applications",
    HOME,
    `${HOME}/.config`,
    `${HOME}/Desktop`,
    `${HOME}/Documents`,
    `${HOME}/Downloads`,
    WORK,
    `${WORK}/.archive`,
    `${WORK}/design-notes`,
    `${WORK}/payments-api`,
    `${WORK}/payments-api/src`,
    `${WORK}/storefront`,
    `${WORK}/storefront/src`,
    `${WORK}/storefront/tests`,
    `${WORK}/unplugged-drive`,
  ]);
  // Still listed by its folder, and gone when anything looks inside it.
  const missing = new Set([`${WORK}/unplugged-drive`]);
  const repositories = new Map<string, Repository>([
    [
      `${WORK}/storefront`,
      {
        owner: "sample",
        repo: "storefront",
        uncommitted: 3,
        branches: [
          branch("main", false),
          branch("checkout-copy", false),
          branch("search-filters", false),
          branch("origin/main", true),
          branch("origin/holiday-banner", true),
          branch("origin/release-2.4", true),
        ],
        worktrees: [
          {
            path: `${HOME}/.traycer/worktrees/storefront/checkout-copy`,
            branch: "checkout-copy",
            locked: false,
            uncommitted: 1,
          },
        ],
        scripts: null,
        prefix: { status: "absent" },
      },
    ],
    [
      `${WORK}/payments-api`,
      {
        owner: "sample",
        repo: "payments-api",
        uncommitted: 0,
        branches: [
          branch("main", false),
          branch("origin/main", true),
          branch("origin/refund-webhooks", true),
        ],
        worktrees: [],
        scripts: {
          setup: script("npm install"),
          teardown: script(""),
          updatedAt: Date.now() - 60 * MINUTE,
        },
        prefix: { status: "malformed" },
      },
    ],
  ]);
  let recent = [
    { path: `${WORK}/storefront`, at: Date.now() - 20 * MINUTE },
    { path: `${WORK}/design-notes`, at: Date.now() - 300 * MINUTE },
    { path: `${WORK}/old-site`, at: Date.now() - 9000 * MINUTE },
  ];
  const remember = (path: string, bump: boolean) => {
    const known = recent.find((entry) => entry.path === path);
    if (known !== undefined && !bump) return;
    recent = [
      { path, at: Date.now() },
      ...recent.filter((entry) => entry.path !== path),
    ];
  };

  const prepare = (path: string): PreparedWorkspaceFolder[] => {
    if (!folders.has(path)) return [];
    const repository = repositories.get(path);
    return [
      {
        workspacePath: path,
        workspaceName: nameOf(path),
        repoIdentifier:
          repository === undefined
            ? null
            : { owner: repository.owner, repo: repository.repo },
        repoUrl: null,
      },
    ];
  };

  const summary = (path: string): WorktreeWorkspaceSummaryV15 => {
    const repository = missing.has(path) ? undefined : repositories.get(path);
    return {
      workspacePath: path,
      isGitRepo: repository !== undefined,
      repoIdentifier:
        repository === undefined
          ? null
          : { owner: repository.owner, repo: repository.repo },
      mainBranch: repository === undefined ? null : "main",
      worktrees:
        repository === undefined
          ? []
          : [
              {
                worktreePath: path,
                branch: "main",
                head: null,
                isMain: true,
                isLocked: false,
              },
              ...repository.worktrees.map((worktree) => ({
                worktreePath: worktree.path,
                branch: worktree.branch,
                sourceBranch: "main",
                head: null,
                isMain: false,
                isLocked: worktree.locked,
              })),
            ],
      scripts: repository?.scripts ?? null,
      resolvedAt: Date.now(),
      repoBranchPrefix: repository?.prefix ?? { status: "absent" },
      presence: folders.has(path) && !missing.has(path) ? "present" : "absent",
    };
  };

  return {
    "workspace.browseFolders": ({ directoryPath }) => {
      const at = directoryPath === null ? HOME : directoryPath || "/";
      if (at !== "/" && at !== "/Users" && !folders.has(at))
        refuse("RPC_ERROR", "This folder doesn’t exist.");
      if (missing.has(at)) refuse("RPC_ERROR", "This folder doesn’t exist.");
      const under = at === "/" ? "/" : `${at}/`;
      const names = new Set(
        [...folders]
          .filter((path) => path.startsWith(under))
          .map((path) => path.slice(under.length).split("/")[0]),
      );
      return {
        directoryPath: at,
        parentPath: at === "/" ? null : parentOf(at),
        entries: [...names].sort().map((name) => ({
          path: under + name,
          name,
          hidden: name.startsWith("."),
        })),
      };
    },
    "workspace.prepareFolders": (params) => {
      const { operation, path } = params;
      let prepared: PreparedWorkspaceFolder[] = [];
      switch (operation) {
        case "prepare":
          prepared = (params.folderPaths ?? []).flatMap(prepare);
          break;
        case "createAndPrepare":
          if (path !== null) {
            folders.add(path);
            prepared = prepare(path);
          }
          break;
        case "recordRecentWorkspace":
          if (path !== null) remember(path, params.bumpRecency === true);
          break;
        case "forgetRecentWorkspace":
          recent = recent.filter((entry) => entry.path !== path);
          break;
      }
      for (const folder of prepared) remember(folder.workspacePath, true);
      return {
        operation,
        folders: prepared,
        repoIdentifiers: prepared.flatMap(({ repoIdentifier }) =>
          repoIdentifier === null ? [] : [repoIdentifier],
        ),
        homeDir: operation === "getHomeDir" ? HOME : null,
        validation: null,
        recentWorkspaces: recent.map((entry) => ({
          path: entry.path,
          lastOpenedAt: new Date(entry.at).toISOString(),
        })),
      };
    },
    "workspace.resolvePathsByRepoIdentifiers": ({ repoIdentifiers }) => ({
      mappings: repoIdentifiers.flatMap((wanted) =>
        [...repositories]
          .filter(
            ([, known]) =>
              known.owner === wanted.owner && known.repo === wanted.repo,
          )
          .map(([workspacePath]) => ({
            repoIdentifier: wanted,
            workspacePath,
          })),
      ),
    }),
    "worktree.listByWorkspacePaths": ({ workspacePaths, scriptRefs }) => ({
      workspaces: workspacePaths.map(summary),
      scriptsAtRefs: scriptRefs.map((asked) => ({
        ...asked,
        scripts: repositories.get(asked.workspacePath)?.scripts ?? null,
      })),
    }),
    "worktree.listBranches": ({ workspacePath, includeRemote }) => {
      const repository = repositories.get(workspacePath);
      return {
        branches: (repository?.branches ?? []).filter(
          ({ isRemoteOnly }) => includeRemote || !isRemoteOnly,
        ),
        uncommittedFileCount: repository?.uncommitted ?? 0,
      };
    },
    "worktree.listAllForHost": () => ({
      nextCursor: null,
      worktrees: [...repositories.values()].flatMap((repository) =>
        repository.worktrees.map((worktree) => ({
          worktreePath: worktree.path,
          repoLabel: repository.repo,
          repoIdentifier: { owner: repository.owner, repo: repository.repo },
          branch: worktree.branch,
          inUse: false,
          uncommittedCount: worktree.uncommitted,
          gitRemovable: true,
          scripts: repository.scripts,
          lastActivityAt: null,
          owners: [],
          branchStatus: null,
          createdAt: null,
          prState: null,
          prNumber: null,
          prUrl: null,
          mergedHeadShaMatches: false,
          submodules: [],
          atBaseCommit: false,
          resolvedAt: Date.now(),
          presence: "present" as const,
          gitUnreadable: false,
        })),
      ),
    }),
    "worktree.setRepoScripts": ({ workspacePath, setup, teardown }) => {
      const repository = repositories.get(workspacePath);
      if (repository !== undefined)
        repository.scripts = { setup, teardown, updatedAt: Date.now() };
      return { updated: repository !== undefined };
    },
    "worktree.setRepoBranchPrefix": ({ workspacePath, branchPrefix }) => {
      const repository = repositories.get(workspacePath);
      if (repository !== undefined)
        repository.prefix =
          branchPrefix === null
            ? { status: "absent" }
            : { status: "present", value: branchPrefix };
      return { updated: repository !== undefined };
    },
  };
}

function script(text: string): WorkspaceScripts["setup"] {
  return { default: text, macos: null, windows: null, linux: null };
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path: string): string =>
  path.slice(0, path.lastIndexOf("/")) || "/";
