import { useLayoutEffect, type ReactNode } from "react";
import { environmentPickValue } from "@/lib/settings-environment-pages";
import { useHostEntryResolution } from "../host-scope/use-settings-host-entry";
import { useHostScope } from "../host-scope/use-host-scope";
import { useConfigurationSource } from "./configuration-source";
import {
  useSettingsEnvironmentPickStore,
  useEnvironmentPick,
} from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  acknowledgeSettingsOpenIntent,
  armSettingsOpenIntent,
  useSettingsOpenIntent,
  type SettingsOpenIntent,
} from "@/stores/tabs/settings-open-intent-store";
import type { ScopedSettingsSection } from "@/stores/settings/settings-scope-store";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

/** A link to the old Hosts tab addresses a computer, even with no id. Never
 * mount the environment editor while determining where that computer is. */
export function HostSettingsEntry(props: {
  readonly section: ScopedSettingsSection;
  readonly children: ReactNode;
}): ReactNode {
  const intent = useSettingsOpenIntent(props.section);
  if (intent?.tab !== "host-entry") return props.children;
  return intent.hostId === null ? (
    <ShownComputer intent={intent} />
  ) : (
    <NamedComputer intent={intent} hostId={intent.hostId} />
  );
}

function ShownComputer({
  intent,
}: {
  readonly intent: SettingsOpenIntent;
}): ReactNode {
  const scope = useHostScope();
  const source = useConfigurationSource();
  const hostId = scope.hostId;
  useLayoutEffect(() => {
    if (hostId !== null) openPlaced(intent, hostId, source.kind === "host");
  }, [intent, hostId, source.kind]);
  return (
    <Placement
      pending={scope.isLoading || hostId !== null}
      retry={scope.listsFailed ? scope.retryLists : null}
    />
  );
}

function NamedComputer({
  intent,
  hostId,
}: {
  readonly intent: SettingsOpenIntent;
  readonly hostId: string;
}): ReactNode {
  const { outcome, failed, retry, retryStatus } =
    useHostEntryResolution(hostId);
  const pick = useEnvironmentPick();
  const source = useConfigurationSource();
  const acts = useSettingsEnvironmentPickStore((s) => s.acts);
  useLayoutEffect(() => {
    if (acts !== intent.act) {
      acknowledgeSettingsOpenIntent(intent.id);
      return;
    }
    if (outcome?.kind !== "complete") return;
    const target = outcome.pick;
    if (environmentPickValue(pick) !== environmentPickValue(target)) {
      useSettingsEnvironmentPickStore.getState().followPick(intent.act, target);
      return;
    }
    // The pick can change before its configuration source mounts.
    if (
      target.kind === "local"
        ? source.kind !== "host"
        : source.kind !== "pool" ||
          source.configuration !== target.kind ||
          (target.kind === "team" &&
            target.environmentId !== source.environmentId)
    )
      return;
    useSettingsHostScopeStore.getState().selectHost(target, outcome.host);
    openPlaced(intent, hostId, target.kind === "local");
  }, [acts, intent, outcome, pick, source, hostId]);
  const again = retryStatus ?? (failed ? retry : null);
  return (
    <Placement
      pending={outcome?.kind !== "abandon" && again === null}
      retry={again}
    />
  );
}

function openPlaced(
  intent: SettingsOpenIntent,
  hostId: string,
  local: boolean,
): void {
  if (local) acknowledgeSettingsOpenIntent(intent.id);
  else
    armSettingsOpenIntent({
      section: intent.section,
      hostId,
      tab: "host-overrides",
      resetToGeneral: false,
      draft: null,
    });
}

function Placement({
  pending,
  retry,
}: {
  readonly pending: boolean;
  readonly retry: (() => void) | null;
}): ReactNode {
  if (pending)
    return (
      <div role="status" aria-label="Loading hosts">
        <MutedAgentSpinner />
      </div>
    );
  return (
    <p role="status" className="text-ui-sm text-muted-foreground">
      {retry === null ? (
        "This host isn’t available. Choose another host."
      ) : (
        <>
          Can't reach{" "}
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            Try again
          </Button>
        </>
      )}
    </p>
  );
}
