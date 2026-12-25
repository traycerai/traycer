import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { refreshConnectorUsage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { connectorServicesViewerFilter } from "@/hooks/environment/use-connector-services";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useConnectorLinkStore } from "@/stores/settings/connector-link-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSystemTabModalApiPublished } from "@/stores/tabs/system-tab-modal-bridge";

/**
 * Opens Settings ▸ Connectors for a link the OS handed the app, in the
 * environment it names. The shell keeps a link until somebody listens, so this
 * listens only while Settings can open: not signed out, and not in the tour.
 */
export function ConnectorLinkBridge(): null {
  const runnerHost = useRunnerHost();
  const queryClient = useQueryClient();
  const [link, setLink] = useState<ConnectorLink | null>(null);
  /** Each arrival is its own object, so the same link sent twice opens twice. */
  const opened = useRef<ConnectorLink | null>(null);
  const signedIn = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const settingsHosted = useSystemTabModalApiPublished();
  const canOpen = signedIn && settingsHosted;
  const environmentId = link?.environmentId ?? null;
  const { resolved, environmentId: personalId } = usePersonalEnvironment(
    environmentId !== null,
  );

  useEffect(() => {
    if (!canOpen) return undefined;
    const subscription = runnerHost.onConnectorLink(setLink);
    return () => {
      subscription.dispose();
    };
  }, [runnerHost, canOpen]);

  useEffect(() => {
    if (link === null || opened.current === link || !canOpen || !resolved)
      return;
    opened.current = link;
    if (environmentId !== null)
      useSettingsEnvironmentPickStore
        .getState()
        .setPick(
          environmentId === personalId
            ? PERSONAL_PICK
            : { kind: "team", environmentId },
        );
    // A page already open must not judge the link by what it read before the
    // press on the dashboard.
    void queryClient.invalidateQueries(
      connectorServicesViewerFilter(readCloudChatViewerId()),
    );
    void refreshConnectorUsage(queryClient);
    useConnectorLinkStore.getState().arrive(link);
    navigateToSettingsSection("mcp-servers");
  }, [link, environmentId, personalId, resolved, canOpen, queryClient]);

  return null;
}
