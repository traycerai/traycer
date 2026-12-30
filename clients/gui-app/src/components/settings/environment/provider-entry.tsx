import { useLayoutEffect, useState, type ReactNode } from "react";
import {
  useSettingsHostScopeStore,
  type ProviderRequest,
} from "@/stores/settings/settings-host-scope-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";

interface Props {
  readonly children: (request: ProviderRequest | null) => ReactNode;
}

// Placement has finished. Deliver the whole request to one mount, even when
// another link opens the same page in an already visible Settings tab.
export function ProviderEntry(props: Props): ReactNode {
  const opens = useSettingsScopeStore((s) => s.opens.providers);
  const target = useSettingsHostScopeStore((s) =>
    s.editing === null ? null : s.hostByEnvironment[s.editing]?.hostId,
  );
  return <Arrival key={JSON.stringify([opens, target])} {...props} />;
}

function Arrival({ children }: Props): ReactNode {
  const [request] = useState(
    () => useSettingsHostScopeStore.getState().providerRequest,
  );
  useLayoutEffect(() => {
    if (
      request !== null &&
      useSettingsHostScopeStore.getState().providerRequest === request
    )
      useSettingsHostScopeStore.setState({ providerRequest: null });
  }, [request]);
  return children(request);
}
