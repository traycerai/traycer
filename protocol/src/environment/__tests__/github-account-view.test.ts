import { describe, expect, it } from "vitest";
import type {
  GithubConnectorAccount,
  GithubSignIn,
} from "../connector-installs";
import {
  githubAccountName,
  githubAccountView,
  githubConnectRefusalView,
  githubFailedAttemptTone,
  githubHeadView,
  githubListedAccountView,
  githubLossLines,
  githubRepositoriesLabel,
  githubRepositoryNamesShown,
  type GithubAccountAction,
  type GithubAccountView,
  type GithubListedAccountView,
} from "../github-account-view";
import type { GithubListedAccount } from "../github-accounts";
import { GITHUB_SELECTION_VERSION, githubAccount } from "./github-fixtures";

const MANAGE = githubAccount.manageUrl;
const OWNER_LINK = "https://traycer.ai/connect/github/acme-team/acme";
const APPROVE_MESSAGE =
  "Can you approve Traycer for acme on GitHub? https://github.com/organizations/acme/settings/installations";
const TEAM_MESSAGE = `Can you connect acme on GitHub for Acme Team? ${OWNER_LINK}`;

function account(
  fields: Partial<GithubConnectorAccount>,
): GithubConnectorAccount {
  return { ...githubAccount, ...fields };
}
function disconnected(
  fields: Partial<GithubConnectorAccount>,
): GithubConnectorAccount {
  return account({ status: "disconnected", ...fields });
}
function waiting(
  fields: Partial<GithubConnectorAccount>,
): GithubConnectorAccount {
  return account({
    status: "awaiting_approval",
    statusReason: "github_install_requested",
    ...fields,
  });
}
function signIn(status: GithubSignIn["status"]): GithubSignIn {
  return {
    status,
    login: status === "none" ? null : "samlee",
    version: GITHUB_SELECTION_VERSION,
    severalUsers: false,
  };
}

function line(
  tone: GithubAccountView["tone"],
  text: string,
  parts: Partial<GithubAccountView>,
): GithubAccountView {
  return {
    tone,
    line: text,
    repositories: null,
    action: null,
    message: null,
    giveUp: null,
    ...parts,
  };
}
const press = (
  kind: "connect" | "install" | "again",
  label: string,
): GithubAccountAction => ({ kind, label });
const signInPress = (
  label: string,
  linkId: string | null,
): GithubAccountAction => ({ kind: "sign-in", label, linkId });
const open = (label: string, url: string): GithubAccountAction => ({
  kind: "open",
  label,
  url,
});

/** A row on which another account is connected, so GitHub's row has no button. */
const besideConnected = (status: GithubSignIn["status"]) => ({
  signIn: signIn(status),
  accounts: [githubAccount],
});

describe("githubAccountView", () => {
  it.each([
    [
      "a connected account",
      account({}),
      line("done", "Connected", { repositories: "3 repositories" }),
    ],
    [
      "new permissions to approve",
      account({ reason: "new_permissions" }),
      line("waiting", "Connected · New permissions to approve", {
        action: open("Review on GitHub", `${MANAGE}/permissions/update`),
      }),
    ],
    [
      "new permissions for who can't open the settings",
      account({ reason: "new_permissions", manageUrl: null }),
      line("waiting", "Connected · New permissions to approve", {}),
    ],
    [
      "a suspension an owner can lift",
      disconnected({ reason: "suspended" }),
      line("failed", "Suspended on GitHub", {
        action: open("Unsuspend on GitHub", MANAGE),
      }),
    ],
    [
      "a suspension for who can't open the settings",
      disconnected({ reason: "suspended", manageUrl: null }),
      line("failed", "Suspended on GitHub", {}),
    ],
    [
      "a suspension only the status reason tells",
      disconnected({ statusReason: "github_installation_suspended" }),
      line("failed", "Suspended on GitHub", {
        action: open("Unsuspend on GitHub", MANAGE),
      }),
    ],
    [
      "a suspension by Traycer",
      disconnected({ reason: "suspended_by_traycer" }),
      line("failed", "Suspended on GitHub", {}),
    ],
    [
      "an account removed on GitHub",
      disconnected({ reason: "removed" }),
      line("failed", "Removed on GitHub", {
        action: press("install", "Reconnect"),
      }),
    ],
    [
      "a declined request",
      waiting({ reason: "declined" }),
      line("failed", "Not approved on GitHub", {
        action: press("install", "Ask again"),
        giveUp: "dismiss",
      }),
    ],
    [
      "an installation nothing connected",
      waiting({ reason: "installed_not_connected" }),
      line("plain", "Installed on GitHub, not connected", {
        action: press("connect", "Connect"),
        giveUp: "dismiss",
      }),
    ],
    [
      "a plain disconnected account",
      disconnected({}),
      line("plain", "Not connected", { repositories: "3 repositories" }),
    ],
    [
      "an account being proven again",
      disconnected({ statusReason: "github_reproving" }),
      line("plain", "Not connected", {
        repositories: "3 repositories",
        action: press("connect", "Reconnect"),
      }),
    ],
  ])("says %s", (_name, pressed, expected) => {
    expect(
      githubAccountView(pressed, besideConnected("linked"), "Acme Team"),
    ).toEqual(expected);
  });

  it.each([
    [
      "with the name and the environment",
      "Sam Lee",
      "Acme Team",
      "Sam Lee left Acme Team",
    ],
    ["without the name", undefined, "Acme Team", "Not connected"],
    ["without the environment", "Sam Lee", null, "Not connected"],
  ])("says who left %s", (_name, personName, environment, text) => {
    expect(
      githubAccountView(
        disconnected({ reason: "person_left", personName }),
        besideConnected("linked"),
        environment,
      ),
    ).toEqual(line("failed", text, { action: signInPress("Reconnect", null) }));
  });

  const plain = (action: GithubAccountAction | null) =>
    line("plain", "Not connected", {
      repositories: "3 repositories",
      action,
    });

  it.each([
    ["unlinked", "none"],
    ["unlinked", "known"],
    ["unlinked", "ended"],
    ["sign_in_ended", "ended"],
  ] as const)(
    "offers the viewer's own %s account a sign-in (%s), unless GitHub's row does",
    (reason, status) => {
      const lost = disconnected({ reason });

      expect(
        githubAccountView(
          lost,
          { signIn: signIn(status), accounts: [lost] },
          null,
        ),
      ).toEqual(plain(null));
      expect(githubAccountView(lost, besideConnected(status), null)).toEqual(
        plain(signInPress("Sign in", lost.linkId)),
      );
    },
  );

  it.each([
    ["unlinked", "linked"],
    ["sign_in_ended", "linked"],
    ["sign_in_ended", "known"],
    ["sign_in_ended", "none"],
  ] as const)(
    "reconnects a %s account that signing in wouldn't bring back (%s)",
    (reason, status) => {
      const lost = disconnected({ reason });

      expect(
        githubAccountView(
          lost,
          { signIn: signIn(status), accounts: [lost] },
          null,
        ),
      ).toEqual(plain(signInPress("Reconnect", null)));
    },
  );

  it.each([
    [
      "a request to an owner",
      waiting({}),
      "Personal",
      line("waiting", "Waiting for a GitHub owner", {
        giveUp: "stop-waiting",
        message: APPROVE_MESSAGE,
      }),
    ],
    [
      "a team's request, with the owner's link",
      waiting({ ownerLink: OWNER_LINK }),
      "Acme Team",
      line("waiting", "Waiting for a GitHub owner", {
        giveUp: "stop-waiting",
        message: TEAM_MESSAGE,
      }),
    ],
    [
      "an owner's link without the environment",
      waiting({ ownerLink: OWNER_LINK }),
      null,
      line("waiting", "Waiting for a GitHub owner", {
        giveUp: "stop-waiting",
        message: APPROVE_MESSAGE,
      }),
    ],
    [
      "a request for an account GitHub hasn't named",
      waiting({ accountLogin: null }),
      "Personal",
      line("waiting", "Waiting for a GitHub owner", {
        giveUp: "stop-waiting",
      }),
    ],
    [
      "an approval that waits for the sign-in",
      waiting({ reason: "sign_in_ended" }),
      "Personal",
      line("done", "Approved on GitHub", {
        giveUp: "stop-waiting",
        action: signInPress("Sign in", githubAccount.linkId),
      }),
    ],
    [
      "an approval that waits for the sign-in of who can't finish yet",
      waiting({ reason: "sign_in_ended", viewerCanFinish: false }),
      "Personal",
      line("done", "Approved on GitHub", {
        giveUp: "stop-waiting",
        action: signInPress("Sign in", githubAccount.linkId),
      }),
    ],
    [
      "an approval the viewer can finish",
      waiting({
        statusReason: "github_install_approved",
        viewerCanFinish: true,
      }),
      "Personal",
      line("done", "Approved on GitHub", {
        giveUp: "stop-waiting",
        action: press("connect", "Connect"),
      }),
    ],
    [
      "an approval only an owner can finish",
      waiting({
        statusReason: "github_install_approved",
        viewerCanFinish: false,
      }),
      "Personal",
      line("waiting", "An owner of acme can finish connecting", {
        giveUp: "stop-waiting",
        message: "Can you finish connecting acme in Traycer?",
      }),
    ],
    [
      "a team's approval only an owner can finish",
      waiting({ reason: "owner_can_finish", ownerLink: OWNER_LINK }),
      "Acme Team",
      line("waiting", "An owner of acme can finish connecting", {
        giveUp: "stop-waiting",
        message: TEAM_MESSAGE,
      }),
    ],
    [
      "an owner's part on an account without a name",
      waiting({ reason: "owner_can_finish", accountLogin: null }),
      "Personal",
      line("waiting", "An owner of this GitHub account can finish connecting", {
        giveUp: "stop-waiting",
      }),
    ],
  ])("says %s", (_name, pressed, environment, expected) => {
    expect(
      githubAccountView(pressed, { accounts: [pressed] }, environment),
    ).toEqual(expected);
  });
});

describe("githubConnectRefusalView", () => {
  it.each([
    [
      "github_removed",
      line("failed", "Removed on GitHub", {
        action: press("install", "Reconnect"),
        giveUp: "dismiss",
      }),
    ],
    [
      "github_suspended",
      line("failed", "Suspended on GitHub", { giveUp: "dismiss" }),
    ],
    [
      "github_owner_required",
      line("failed", "Only an owner can connect it", {
        message: "Can you connect globex on GitHub from Traycer?",
        giveUp: "dismiss",
      }),
    ],
    [
      "github_sign_in_required",
      line("failed", "Your GitHub sign-in ended", {
        action: signInPress("Sign in", null),
        giveUp: "dismiss",
      }),
    ],
    [
      "broker_unavailable",
      line("failed", "GitHub didn’t answer", {
        action: press("again", "Try again"),
        giveUp: "dismiss",
      }),
    ],
    [
      "github_unavailable",
      line("failed", "GitHub didn’t answer", {
        action: press("again", "Try again"),
        giveUp: "dismiss",
      }),
    ],
    [
      "revision_conflict",
      line("failed", "The connector changed while you were connecting", {
        action: signInPress("Try again", null),
        giveUp: "dismiss",
      }),
    ],
    [
      "a_later_code",
      line("failed", "Something went wrong in Traycer", {
        action: signInPress("Try again", null),
        giveUp: "dismiss",
      }),
    ],
    [
      "connector_app_update_required",
      line("failed", "Update Traycer to connect GitHub", {
        giveUp: "dismiss",
      }),
    ],
  ])("answers %s", (code, expected) => {
    expect(githubConnectRefusalView(code, "globex")).toEqual(expected);
  });
});

describe("githubHeadView", () => {
  const head = (
    tone: "done" | "plain" | "failed",
    text: string,
    signsInFor: string | null,
  ) => ({ tone, line: text, signsInFor });
  const none = head("plain", "Not connected", null);
  const lostEnded = disconnected({
    reason: "sign_in_ended",
    linkId: "6f9c3152-a81c-48fb-96b0-d99b5229e064",
  });
  const lostUnlinked = disconnected({
    reason: "unlinked",
    linkId: "57810fa0-28d5-44fa-9e30-5d2a562678d2",
  });
  const ended = head("failed", "Your GitHub sign-in ended", lostEnded.linkId);
  const unlinked = head("plain", "Not connected", lostUnlinked.linkId);

  const statuses = [undefined, "none", "known", "linked", "ended"] as const;
  it.each(
    statuses.flatMap((status) => [
      { status, name: "no account", accounts: [], expected: none },
      {
        status,
        name: "a connected account beside lost ones",
        accounts: [githubAccount, lostEnded, lostUnlinked],
        expected: head("done", "Connected", null),
      },
      {
        status,
        name: "an account with an ended sign-in",
        accounts: [lostEnded],
        expected: status === "ended" ? ended : none,
      },
      {
        status,
        name: "an unlinked account",
        accounts: [lostUnlinked],
        expected: status === "linked" ? none : unlinked,
      },
      {
        status,
        name: "only an approval that waits for the sign-in",
        accounts: [waiting({ reason: "sign_in_ended" })],
        expected: none,
      },
    ]),
  )("with sign-in $status and $name", ({ status, accounts, expected }) => {
    expect(
      githubHeadView({
        signIn: status === undefined ? undefined : signIn(status),
        accounts,
      }),
    ).toEqual(expected);
  });

  it("puts an ended sign-in before an unlinked account", () => {
    expect(
      githubHeadView({
        signIn: signIn("ended"),
        accounts: [lostUnlinked, lostEnded],
      }),
    ).toEqual(ended);
  });
});

describe("githubFailedAttemptTone", () => {
  it.each([
    ["connector_access_denied", "plain"],
    ["connector_state_expired", "failed"],
  ])("draws %s as %s", (code, tone) => {
    expect(githubFailedAttemptTone(code)).toBe(tone);
  });
});

describe("githubListedAccountView", () => {
  const listed: GithubListedAccount = {
    installationId: "41",
    accountLogin: "acme",
    accountType: "Organization",
    repositorySelection: "selected",
    repositoryCount: 3,
    state: "available",
    linkId: null,
    manageUrl: null,
    alsoIn: [],
  };
  const nothing = {
    kind: null,
    repositories: null,
    alsoIn: null,
    state: null,
  };
  const organization = {
    ...nothing,
    kind: "Organization",
    repositories: "3 repositories",
  };

  it.each<[string, Partial<GithubListedAccount>, GithubListedAccountView]>([
    ["an organization to connect", {}, organization],
    [
      "the person's own account",
      {
        accountLogin: "samlee",
        accountType: "User",
        repositorySelection: "all",
      },
      { ...nothing, kind: "Your account", repositories: "All repositories" },
    ],
    [
      "another person's account",
      { accountLogin: "robin", accountType: "User" },
      { ...nothing, repositories: "3 repositories" },
    ],
    [
      "an account in two other environments",
      { alsoIn: ["Acme Team", "Launch"] },
      { ...organization, alsoIn: "Also in Acme Team, Launch" },
    ],
    [
      "an account in three other environments",
      { alsoIn: ["Acme Team", "Launch", "Docs"] },
      { ...organization, alsoIn: "Also in Acme Team, Launch and 1 more" },
    ],
    [
      "a connected account",
      { state: "connected", alsoIn: ["Acme Team"] },
      { ...organization, state: { tone: "done", line: "Connected" } },
    ],
    [
      "a request",
      { state: "waiting", alsoIn: ["Acme Team"] },
      {
        ...nothing,
        kind: "Organization",
        state: { tone: "waiting", line: "Waiting for a GitHub owner" },
      },
    ],
    [
      "an account only an owner connects",
      { state: "owner_only", alsoIn: ["Acme Team"] },
      { ...nothing, kind: "Only an owner can connect it" },
    ],
  ])("lists %s", (_name, fields, expected) => {
    expect(githubListedAccountView({ ...listed, ...fields }, "samlee")).toEqual(
      expected,
    );
  });
});

describe("GitHub repository words", () => {
  it("stands in for an account GitHub hasn't named", () => {
    expect(githubAccountName("acme")).toBe("acme");
    expect(githubAccountName(null)).toBe("GitHub account");
  });

  it.each([
    ["all", null, undefined, "All repositories"],
    ["selected", 1, undefined, "1 repository"],
    ["selected", 0, undefined, "0 repositories"],
    ["selected", null, undefined, null],
    [null, null, undefined, null],
    ["all", 9, 2, "2 repositories"],
  ] as const)(
    "counts selection %s, count %s, viewer's %s as %s",
    (repositorySelection, repositoryCount, viewerRepositoryCount, label) => {
      expect(
        githubRepositoriesLabel({
          repositorySelection,
          repositoryCount,
          viewerRepositoryCount,
        }),
      ).toBe(label);
    },
  );

  it.each([
    ["everything fits", ["api", "docs"], false, null, null],
    [
      "the answer holds them all",
      ["api", "docs", "web"],
      false,
      9,
      "and 1 more",
    ],
    ["the account has more", ["api", "docs", "web"], true, 9, "and 7 more"],
    ["the count is missing", ["api", "docs", "web"], true, null, null],
    ["the count is too small", ["api", "docs", "web"], true, 1, null],
  ])("names two repositories when %s", (_name, names, more, count, rest) => {
    expect(githubRepositoryNamesShown({ names, more }, count, 2)).toEqual({
      names: ["api", "docs"],
      rest,
    });
  });

  it("names each thing a person loses, then the recognition", () => {
    const loss = {
      accounts: ["acme-labs"],
      partial: [{ accountLogin: "acme", lost: 2, total: 3 }],
      requests: ["globex"],
      recognition: true,
    };

    expect(githubLossLines(loss, "samlee")).toEqual([
      "acme-labs",
      "2 of 3 acme repositories",
      "Request for globex",
      "Bots recognizing samlee on GitHub",
    ]);
    expect(
      githubLossLines({ ...loss, recognition: false }, "samlee"),
    ).toHaveLength(3);
  });
});
