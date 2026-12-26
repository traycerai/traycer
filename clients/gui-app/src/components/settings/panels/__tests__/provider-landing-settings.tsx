import { use, useEffect, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { SettingsPane } from "@/components/settings/__tests__/settings-pane-fixture";
import { publishSettingsSurface } from "@/components/settings/__tests__/settings-surface-fixture";
import { PROVIDER } from "@/components/settings/panels/__tests__/held-provider-list";
import { run } from "@/components/settings/panels/__tests__/provider-landing-fixture";
import { AppearanceSettingsPanel } from "@/components/settings/panels/appearance-settings-panel";
import { ProviderUsageLimitsSection } from "@/components/settings/panels/provider-usage-limits-section";
import { HostRuntimeContext } from "@/lib/host";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

/** The app's own host, which a surface that follows it reads through. */
function FollowedHost(props: { readonly children: ReactNode }): ReactNode {
  const binding = use(HostRuntimeContext);
  if (binding === null) throw new Error("no host runtime");
  return (
    <HostRuntimeContext.Provider
      value={{ ...binding, hostClient: run.client, hostId: "host-a" }}
    >
      {props.children}
    </HostRuntimeContext.Provider>
  );
}

/** Settings as its surface draws it: one section in the surface's pane. */
export function Settings(props: {
  readonly first: SettingsSectionId;
}): ReactNode {
  const [section, setSection] = useState<SettingsSectionId>(props.first);
  useEffect(() => {
    publishSettingsSurface(setSection);
    return () => setSystemTabModalApi(null);
  }, []);
  return (
    <QueryClientProvider client={run.queryClient}>
      <HostRuntimeTestProvider>
        <FollowedHost>
          <SettingsPane section={section}>
            {section === "appearance" ? (
              <AppearanceSettingsPanel />
            ) : (
              <ProviderUsageLimitsSection providerId={PROVIDER} />
            )}
          </SettingsPane>
        </FollowedHost>
      </HostRuntimeTestProvider>
    </QueryClientProvider>
  );
}
