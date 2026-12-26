import { useContext, useState, type ReactNode } from "react";
import { SettingsDetailsButton } from "@/components/settings/details/settings-details-button";
import { useDetailsEnvironmentId } from "@/components/settings/details/use-details-environment-id";
import { useHostsRunningPersonal } from "@/components/settings/environment/use-hosts-running-configuration";
import {
  SecretsHeaderDetailsHidden,
  SetSecretsHeaderDetailsHidden,
} from "@/components/settings/secrets/secrets-header-details-visibility";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

/** Where the Secrets page below the header can take the header's `Details` away. */
export function SecretsHeaderDetailsScope(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [hidden, setHidden] = useState(false);
  return (
    <SetSecretsHeaderDetailsHidden.Provider value={setHidden}>
      <SecretsHeaderDetailsHidden.Provider value={hidden}>
        {props.children}
      </SecretsHeaderDetailsHidden.Provider>
    </SetSecretsHeaderDetailsHidden.Provider>
  );
}

/**
 * The Secrets page's `Details`: the configuration's secrets, including
 * recent removals.
 */
export function SecretsHeaderDetails(): ReactNode {
  const pick = useEnvironmentPick();
  // On a Local pick nothing else holds the host list the drawer counts
  // sandboxes from.
  useHostsRunningPersonal(pick.kind === "local");
  const environmentId = useDetailsEnvironmentId();
  const hidden = useContext(SecretsHeaderDetailsHidden);
  if (environmentId === null || hidden) return null;
  return (
    <SettingsDetailsButton
      subject={{ environmentId, kind: "secret", key: "" }}
      title="Secrets"
      controls={null}
    />
  );
}
