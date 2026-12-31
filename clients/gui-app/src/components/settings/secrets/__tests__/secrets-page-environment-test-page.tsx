import { useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ConfigurationSourceContext,
  type ConfigurationRole,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { requireTeamHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { HeldValueHostRuntime } from "@/components/settings/personal/__tests__/held-value-host-runtime";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";

export const PERSONAL_HOST_ID = "10000000-0000-4000-8000-000000000001";

/** The page where a computer's own Settings places it, with Add in the header. */
function PageWithHeaderAction(): ReactNode {
  const [action, setAction] = useState<ReactNode>(null);
  return (
    <>
      {action}
      <SecretsPage
        client={requireTeamHostClient()}
        hostId={PERSONAL_HOST_ID}
        emptyText="No secrets."
        hostName={() => "mac-laptop"}
        onHeaderActionChange={setAction}
      />
    </>
  );
}

/** Flips the viewer between a writer and a role the app does not know. */
export interface RoleStore {
  /** The role the viewer holds now; `undefined` leaves the source's own. */
  override: ConfigurationRole | null | undefined;
  /** Another configuration to show; null for the mounted one. */
  source: ConfigurationSource | null;
  readonly listeners: Set<() => void>;
}

export function RoleOverride(props: {
  readonly store: RoleStore;
  readonly source: ConfigurationSource;
  readonly children: ReactNode;
}): ReactNode {
  const { store } = props;
  const subscribe = (listener: () => void): (() => void) => {
    store.listeners.add(listener);
    return () => store.listeners.delete(listener);
  };
  const override = useSyncExternalStore(subscribe, () => store.override);
  const source =
    useSyncExternalStore(subscribe, () => store.source) ?? props.source;
  if (source.kind !== "pool") throw new Error("Expected a pool source");
  return (
    <ConfigurationSourceContext.Provider
      value={
        override === undefined ? source : { ...source, effectiveRole: override }
      }
    >
      {props.children}
    </ConfigurationSourceContext.Provider>
  );
}

export function PageUnderTest(props: {
  readonly mode: "panel" | "page" | "framed" | undefined;
}): ReactNode {
  if (props.mode === "page") return <PageWithHeaderAction />;
  if (props.mode === "framed") {
    return (
      <HeldValueHostRuntime>
        <PersonalPageFrame section="secrets">
          <SecretsSettingsPanel />
        </PersonalPageFrame>
      </HeldValueHostRuntime>
    );
  }
  return <SecretsSettingsPanel />;
}
