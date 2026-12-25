import { useRef, useState } from "react";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import { lookAtGithubAccount } from "@/hooks/environment/github-account-operations";
import { useRereadOnReturn } from "@/hooks/environment/use-reread-after-add-to-team";
import { useConnectorLauncher } from "@/lib/links/open-external-link";
import { useOpenLink } from "@/lib/links/open-link";
import { runConnectorOperation } from "./connector-return-operation";

export interface GithubPageAccount {
  readonly accountLogin: string | null;
  readonly linkId: string | null;
}

export type OpenGithubPage = (account: GithubPageAccount, url: string) => void;

type PageConnection = Pick<GithubConnection, "row" | "scope" | "waiting">;

/** Opens an account's page on GitHub. */
export function useOpenGithubPage({
  row,
  scope,
  waiting,
}: PageConnection): OpenGithubPage {
  const openLink = useOpenLink();
  const { openLaunch } = useConnectorLauncher();
  const opening = useRef(false);
  return (account, url) => {
    if (opening.current) return;
    const open = () => void openLink(url, "account", null);
    // GitHub shows the page to one of the person's users and hides it from the
    // others, so the browser asks which one first. One trip at a time does.
    if (
      row?.github.signIn?.severalUsers !== true ||
      scope === null ||
      waiting
    ) {
      open();
      return;
    }
    opening.current = true;
    void runConnectorOperation(scope.client, () =>
      lookAtGithubAccount(scope, row, account, openLaunch),
    )
      .catch(() => {
        if (scope.cloud.onOriginSignIn()) open();
      })
      .finally(() => {
        opening.current = false;
      });
  };
}

/**
 * Opens an account's page on GitHub, and rereads what is shown here each time
 * the person returns to the app from then on.
 */
export function useGithubAccountPage(
  connection: PageConnection,
  reread: () => Promise<void>,
): OpenGithubPage {
  const openPage = useOpenGithubPage(connection);
  const [opened, setOpened] = useState(false);
  useRereadOnReturn(opened, reread);
  return (account, url) => {
    setOpened(true);
    openPage(account, url);
  };
}
