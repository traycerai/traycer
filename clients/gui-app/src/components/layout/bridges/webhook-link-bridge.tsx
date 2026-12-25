import { useEffect, useRef, useState } from "react";
import type { OpenedWebhookLink } from "@traycer-clients/shared/platform/runner-host";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  getSystemTabModalApi,
  useSystemModalsAvailable,
} from "@/stores/tabs/system-tab-modal-bridge";

/**
 * Opens Settings at Webhook when the app was opened at its address, in the
 * environment the address names while the person has that one, and otherwise
 * where Settings already is. The shell keeps an early address, so this listens
 * only once Settings can open.
 */
export function WebhookLinkBridge(): null {
  const links = useRunnerHostOrNull()?.webhookLinks ?? null;
  const ready = useSystemModalsAvailable();
  const [opened, setOpened] = useState<OpenedWebhookLink | null>(null);
  const handled = useRef<OpenedWebhookLink | null>(null);
  const named = opened?.environmentId ?? null;
  const list = useEnvironmentListQuery(named !== null);
  const environment = list.data?.environments.find(
    ({ environmentId }) => environmentId === named,
  );
  const reading =
    named !== null && environment === undefined && list.isFetching;

  useEffect(() => {
    if (links === null || !ready) return;
    const subscription = links.onOpened((link) => setOpened({ ...link }));
    return () => {
      subscription.dispose();
    };
  }, [links, ready]);

  useEffect(() => {
    if (opened === null || handled.current === opened || reading) return;
    handled.current = opened;
    if (environment !== undefined) {
      const { ownerKind, environmentId } = environment;
      useSettingsEnvironmentPickStore
        .getState()
        .setPick(
          ownerKind === "user"
            ? PERSONAL_PICK
            : { kind: "team", environmentId },
        );
    }
    getSystemTabModalApi()?.openSettings({
      section: "mcp-servers",
      tab: "webhook",
      draft: null,
      hostId: null,
      resetToGeneral: false,
    });
  }, [environment, opened, reading]);
  return null;
}
