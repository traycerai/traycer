import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type { GithubAccountAction } from "@traycer/protocol/environment/github-account-view";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { githubInstallTrip } from "./connector-selection";
import type { OpenGithubPage } from "./use-github-account-page";

/** The action of an account's own line, on the way that needs no browser first. */
export function pressGithubAccountAction(
  connection: GithubConnection,
  account: GithubConnectorAccount,
  action: GithubAccountAction,
  openPage: OpenGithubPage,
): void {
  const { accountLogin, accountType, linkId, installationId } = account;
  const github = connection.row?.github;
  switch (action.kind) {
    case "open":
      openPage(account, action.url);
      return;
    case "install":
      connection.start(githubInstallTrip(accountLogin, linkId));
      return;
    case "sign-in":
      if (action.linkId === null) connection.choose();
      else connection.start({ trip: "connect", linkId: action.linkId });
      return;
    case "again":
    case "connect":
      if (installationId === undefined || github === undefined)
        connection.start({ trip: "connect", linkId });
      else
        connection.connectAccount(
          { installationId, accountLogin, accountType },
          github.signIn?.version ?? github.selectionVersion,
        );
  }
}
