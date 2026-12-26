import {
  GITHUB_ACCOUNT_COPY as COPY,
  type GithubConnectorAccount,
  type GithubSignIn,
} from "./connector-installs";
import {
  connectorFailureLine,
  githubConnectMessage,
  githubFinishMessage,
  githubOwnerMessage,
  githubTeamMessage,
} from "./connector-list";
import type { GithubListedAccount, GithubSignInLoss } from "./github-accounts";

/**
 * What GitHub's row, its accounts and the account list say. The app and the
 * dashboard draw the same ones, so both take them from here.
 */

export type GithubLineTone = "done" | "plain" | "waiting" | "failed";

/** An account's name, or what stands for one GitHub hasn't told yet. */
export function githubAccountName(login: string | null): string {
  return login ?? COPY.account;
}

/** "3 repositories". Null while the number isn't known. */
export function githubRepositoriesLabel(account: {
  readonly repositorySelection: "all" | "selected" | null;
  readonly repositoryCount: number | null;
  readonly viewerRepositoryCount?: number | undefined;
}): string | null {
  const { repositorySelection, repositoryCount, viewerRepositoryCount } =
    account;
  if (viewerRepositoryCount !== undefined)
    return COPY.count(viewerRepositoryCount);
  if (repositorySelection === "all") return COPY.all;
  return repositoryCount === null ? null : COPY.count(repositoryCount);
}

/**
 * The names to show of an account's repositories, and the words for the rest.
 * `rest` is null when nothing is left out, and when the count says fewer than
 * are left out: no number is better than a wrong one.
 */
export function githubRepositoryNamesShown(
  {
    names,
    more,
  }: { readonly names: readonly string[]; readonly more: boolean },
  count: number | null,
  most: number,
): { readonly names: readonly string[]; readonly rest: string | null } {
  const shown = names.slice(0, most);
  const total = more ? count : names.length;
  const left = total === null ? 0 : total - shown.length;
  return { names: shown, rest: left > 0 ? COPY.andMore(left) : null };
}

/** What the button on an account's own line does. */
export type GithubAccountAction =
  /** Connects the account, without a browser when it names an installation. */
  | { readonly kind: "connect"; readonly label: string }
  /** The install page on GitHub, for this account. */
  | { readonly kind: "install"; readonly label: string }
  /**
   * The account list, after GitHub's approval when there is no sign-in.
   * `linkId` is the account that signing in brings back, if it is for one.
   */
  | {
      readonly kind: "sign-in";
      readonly label: string;
      readonly linkId: string | null;
    }
  /** The same press once more. */
  | { readonly kind: "again"; readonly label: string }
  /** The account's page on GitHub. */
  | {
      readonly kind: "open";
      readonly label: string;
      readonly url: string;
    };

export interface GithubAccountView {
  readonly tone: GithubLineTone;
  readonly line: string;
  /** Said after the line, as its own part: pressing it can show the names. */
  readonly repositories: string | null;
  readonly action: GithubAccountAction | null;
  /** What to send to the owner who has to act. */
  readonly message: string | null;
  /** How the line is given up when it isn't a connected account. */
  readonly giveUp: "stop-waiting" | "dismiss" | null;
}

function view(
  tone: GithubLineTone,
  line: string,
  parts: Partial<GithubAccountView>,
): GithubAccountView {
  return {
    tone,
    line,
    repositories: null,
    action: null,
    message: null,
    giveUp: null,
    ...parts,
  };
}

interface GithubStanding {
  readonly signIn?: GithubSignIn | undefined;
  readonly accounts: readonly GithubConnectorAccount[];
}

/** An account's line under GitHub's row. `environment` is null when unknown. */
export function githubAccountView(
  account: GithubConnectorAccount,
  github: GithubStanding,
  environment: string | null,
): GithubAccountView {
  const { status, statusReason, manageUrl } = account;
  const reason =
    account.reason ??
    (statusReason === "github_installation_suspended"
      ? "suspended"
      : undefined);
  const open = (label: string, page: string): GithubAccountAction | null =>
    manageUrl === null ? null : { kind: "open", label, url: manageUrl + page };
  if (status === "connected")
    return reason === "new_permissions"
      ? view("waiting", `${COPY.connected} · ${COPY.newPermissions}`, {
          action: open(COPY.review, "/permissions/update"),
        })
      : view("done", COPY.connected, {
          repositories: githubRepositoriesLabel(account),
        });

  switch (reason) {
    case "suspended":
      return view("failed", COPY.suspended, {
        action: open(COPY.unsuspend, ""),
      });
    case "suspended_by_traycer":
      return view("failed", COPY.suspended, {});
    case "removed":
      return view("failed", COPY.removed, {
        action: { kind: "install", label: COPY.reconnect },
      });
    case "declined":
      return view("failed", COPY.declined, {
        action: { kind: "install", label: COPY.askAgain },
        giveUp: "dismiss",
      });
    case "installed_not_connected":
      return view("plain", COPY.installedNotConnected, {
        action: { kind: "connect", label: COPY.connect },
        giveUp: "dismiss",
      });
    case "person_left":
      return view(
        "failed",
        account.personName === undefined || environment === null
          ? COPY.disconnected
          : COPY.personLeft(account.personName, environment),
        { action: { kind: "sign-in", label: COPY.reconnect, linkId: null } },
      );
    default:
      return status === "awaiting_approval"
        ? githubRequestView(account, environment)
        : view("plain", COPY.disconnected, {
            repositories: githubRepositoriesLabel(account),
            action: lostSignInAction(account, github),
          });
  }
}

/** A request to an owner of the account, until it is connected or given up. */
function githubRequestView(
  account: GithubConnectorAccount,
  environment: string | null,
): GithubAccountView {
  const giveUp = "stop-waiting";
  const { reason, statusReason, viewerCanFinish, linkId } = account;
  if (
    reason === "owner_can_finish" ||
    (reason === undefined && viewerCanFinish === false)
  )
    return view("waiting", COPY.ownerCanFinish(account.accountLogin), {
      giveUp,
      message: githubRequestMessage(account, environment),
    });
  if (reason === "sign_in_ended")
    return view("done", COPY.approvedOnGithub, {
      giveUp,
      action: { kind: "sign-in", label: COPY.signIn, linkId },
    });
  if (statusReason === "github_install_approved")
    return view("done", COPY.approvedOnGithub, {
      giveUp,
      action: { kind: "connect", label: COPY.connect },
    });
  return view("waiting", COPY.requested, {
    giveUp,
    message: githubRequestMessage(account, environment),
  });
}

/** Whether signing in again is up to the viewer, and not to somebody else. */
function viewerSignsInAgain(
  { status, reason }: GithubConnectorAccount,
  { signIn }: GithubStanding,
): boolean {
  if (status !== "disconnected" || signIn?.status === "linked") return false;
  return (
    reason === "unlinked" ||
    (reason === "sign_in_ended" && signIn?.status === "ended")
  );
}

/** GitHub's own row has the button while it is the row that signs in. */
function lostSignInAction(
  account: GithubConnectorAccount,
  github: GithubStanding,
): GithubAccountAction | null {
  if (account.reason === "unlinked" || account.reason === "sign_in_ended") {
    if (!viewerSignsInAgain(account, github))
      return { kind: "sign-in", label: COPY.reconnect, linkId: null };
    return githubHeadView(github).signsInFor === null
      ? { kind: "sign-in", label: COPY.signIn, linkId: account.linkId }
      : null;
  }
  return account.statusReason === "github_reproving"
    ? { kind: "connect", label: COPY.reconnect }
    : null;
}

/** A press on Connect in the account list that connected nothing. */
export function githubConnectRefusalView(
  code: string,
  login: string,
): GithubAccountView {
  const failed = (
    line: string,
    parts: Partial<GithubAccountView>,
  ): GithubAccountView => view("failed", line, { giveUp: "dismiss", ...parts });
  switch (code) {
    case "github_removed":
      return failed(COPY.removed, {
        action: { kind: "install", label: COPY.reconnect },
      });
    case "github_suspended":
      return failed(COPY.suspended, {});
    case "github_owner_required":
      return failed(COPY.ownerOnly, { message: githubConnectMessage(login) });
    case "github_sign_in_required":
      return failed(COPY.signInEnded, {
        action: { kind: "sign-in", label: COPY.signIn, linkId: null },
      });
    case "broker_unavailable":
    case "github_unavailable":
      return failed(COPY.noAnswer, {
        action: { kind: "again", label: COPY.tryAgain },
      });
    default: {
      const { line, retry } = connectorFailureLine(
        { code, reason: null, approvalUrl: null },
        {
          catalogueId: "github",
          name: "GitHub",
          environment: null,
          connectorsUrl: null,
        },
      );
      return failed(line, {
        // The list is read again: what it showed no longer stands.
        action: retry
          ? { kind: "sign-in", label: COPY.tryAgain, linkId: null }
          : null,
      });
    }
  }
}

/** What to send to the owner a request waits for. */
function githubRequestMessage(
  account: GithubConnectorAccount,
  environment: string | null,
): string | null {
  const { accountLogin, ownerLink } = account;
  if (accountLogin === null) return null;
  if (ownerLink !== undefined && environment !== null)
    return githubTeamMessage(accountLogin, environment, ownerLink);
  return account.statusReason === "github_install_approved"
    ? githubFinishMessage(accountLogin)
    : githubOwnerMessage(accountLogin);
}

/** How GitHub's own row reads after an attempt that ended with `code`. */
export function githubFailedAttemptTone(code: string): GithubLineTone {
  // The person stopped it themselves: nothing went wrong.
  return code === "connector_access_denied" ? "plain" : "failed";
}

export interface GithubHeadView {
  readonly tone: GithubLineTone;
  readonly line: string;
  /**
   * The account that signing in again brings back, by its `linkId`. Its button
   * takes the place of adding an account. Null while there is none.
   */
  readonly signsInFor: string | null;
}

/** GitHub's own row, while no connection of it is under way. */
export function githubHeadView(github: GithubStanding): GithubHeadView {
  const { accounts } = github;
  if (accounts.some((account) => account.status === "connected"))
    return { tone: "done", line: COPY.connected, signsInFor: null };
  const lost = accounts.filter((account) =>
    viewerSignsInAgain(account, github),
  );
  const ended = lost.find((account) => account.reason === "sign_in_ended");
  if (ended !== undefined)
    return {
      tone: "failed",
      line: COPY.signInEnded,
      signsInFor: ended.linkId,
    };
  return {
    tone: "plain",
    line: COPY.disconnected,
    signsInFor: lost[0]?.linkId ?? null,
  };
}

export interface GithubListedAccountView {
  /** The parts of the line under the name: what it is, then its repositories. */
  readonly kind: string | null;
  readonly repositories: string | null;
  readonly alsoIn: string | null;
  /** The state in the button's place. Null while there is a button. */
  readonly state: {
    readonly tone: GithubLineTone;
    readonly line: string;
  } | null;
}

/** An account in the list, for the GitHub user `login`. */
export function githubListedAccountView(
  account: GithubListedAccount,
  login: string,
): GithubListedAccountView {
  const { state, accountLogin, accountType } = account;
  const plain = (kind: string): GithubListedAccountView => ({
    kind,
    repositories: null,
    alsoIn: null,
    state: null,
  });
  if (state === "owner_only") return plain(COPY.ownerOnly);
  const kind =
    accountType === "Organization"
      ? COPY.organization
      : accountLogin === login
        ? COPY.yourAccount
        : null;
  if (state === "waiting")
    return {
      kind,
      repositories: null,
      alsoIn: null,
      state: { tone: "waiting", line: COPY.requested },
    };
  const connected = state === "connected";
  return {
    kind,
    repositories: githubRepositoriesLabel(account),
    alsoIn:
      connected || account.alsoIn.length === 0
        ? null
        : COPY.alsoIn(account.alsoIn),
    state: connected ? { tone: "done", line: COPY.connected } : null,
  };
}

/** What Unlink and Switch name under "You lose". `login` is the user who goes. */
export function githubLossLines(
  loss: GithubSignInLoss,
  login: string,
): readonly string[] {
  return [
    ...loss.accounts,
    ...loss.partial.map(({ lost, total, accountLogin }) =>
      COPY.loseRepositories(lost, total, accountLogin),
    ),
    ...loss.requests.map(COPY.loseRequest),
    ...(loss.recognition ? [COPY.loseRecognition(login)] : []),
  ];
}
