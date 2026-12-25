import { useEffect, useRef, useState } from "react";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/**
 * Opens Settings ▸ Connectors for a link the OS handed the app, in the
 * environment it names. One that comes while nobody is signed in waits for the
 * sign-in.
 */
export function ConnectorLinkBridge(): null {
  const runnerHost = useRunnerHost();
  const [link, setLink] = useState<ConnectorLink | null>(null);
  /** Each arrival is its own object, so the same link sent twice opens twice. */
  const opened = useRef<ConnectorLink | null>(null);
  const signedIn = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const environmentId = link?.environmentId ?? null;
  const { resolved, environmentId: personalId } = usePersonalEnvironment(
    environmentId !== null,
  );

  useEffect(() => {
    const subscription = runnerHost.onConnectorLink(setLink);
    return () => {
      subscription.dispose();
    };
  }, [runnerHost]);

  useEffect(() => {
    if (link === null || opened.current === link || !signedIn || !resolved)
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
    navigateToSettingsSection("mcp-servers");
  }, [link, environmentId, personalId, resolved, signedIn]);

  return null;
}
