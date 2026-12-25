import { useEffect, useState, type ReactNode } from "react";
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
export function WebhookLinkBridge(): ReactNode {
  const links = useRunnerHostOrNull()?.webhookLinks ?? null;
  const ready = useSystemModalsAvailable();
  const [opened, setOpened] = useState<OpenedWebhookLink | null>(null);

  useEffect(() => {
    if (links === null || !ready) return;
    const subscription = links.onOpened(setOpened);
    return () => {
      subscription.dispose();
    };
  }, [links, ready]);

  return opened === null ? null : (
    <OpenedLink link={opened} onHandled={setOpened} />
  );
}

/** One opened address, mounted only until Settings has opened for it. */
function OpenedLink(props: {
  readonly link: OpenedWebhookLink;
  readonly onHandled: (next: null) => void;
}): null {
  const { link, onHandled } = props;
  const named = link.environmentId;
  const list = useEnvironmentListQuery(named !== null ? "at-once" : false);
  const environment = list.data?.environments.find(
    ({ environmentId }) => environmentId === named,
  );
  const reading =
    named !== null && environment === undefined && list.isFetching;

  useEffect(() => {
    if (reading) return;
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
    onHandled(null);
  }, [environment, onHandled, reading]);
  return null;
}
