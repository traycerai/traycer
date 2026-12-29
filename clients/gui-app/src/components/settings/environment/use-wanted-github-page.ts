import { useEffect } from "react";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { PERSONAL_CONFIGURATION_ID } from "@/lib/settings-environment-pages";
import {
  githubInView,
  useGithubAccountsStore,
  wantGithubPage,
} from "@/stores/settings/github-accounts-store";
import { useSystemTabModalApiPublished } from "@/stores/tabs/system-tab-modal-bridge";
import { openEnvironmentPage } from "./open-environment-page";

/**
 * Opens Connectors for whoever comes back from GitHub to a row that is out of
 * sight. A phone often starts the app again for that, and then neither Settings
 * nor the list that tells Personal from a team is there yet: it waits for both.
 */
export function useWantedGithubPage(): void {
  const wanted = useGithubAccountsStore(({ pageFor }) => pageFor);
  const settingsCanOpen = useSystemTabModalApiPublished();
  const { data, isError } = useEnvironmentListQuery(wanted !== null);
  useEffect(() => {
    if (wanted === null) return;
    if (githubInView(wanted) || (data === undefined && isError)) {
      wantGithubPage(null);
      return;
    }
    if (data === undefined || !settingsCanOpen) return;
    wantGithubPage(null);
    const personal = data.environments.some(
      (item) => item.environmentId === wanted && item.ownerKind === "user",
    );
    openEnvironmentPage({
      configurationId: personal ? PERSONAL_CONFIGURATION_ID : wanted,
      pageId: "mcp-servers",
    });
  }, [wanted, settingsCanOpen, data, isError]);
}
