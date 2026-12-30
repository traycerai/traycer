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
  const editing = useSettingsHostScopeStore((s) => s.editing);
  const source = useConfigurationSource();
  const pick = useEnvironmentPick();
  if (intent?.tab !== "host-entry") {
    if (
      source.kind === "host" &&
      editing !== null &&
      (pick.kind !== "local" || editing !== environmentPickValue(pick))
    )
      return <Placement pending={pick.kind === "unresolved"} retry={null} />;
    return props.children;
  }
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
  const pick = useEnvironmentPick();
  const hostId = scope.hostId;
  useLayoutEffect(() => {
    if (hostId === null || pick.kind === "unresolved") return;
    useSettingsHostScopeStore.getState().editHost(environmentPickValue(pick), {
      hostId,
      name: scope.host?.name ?? hostId,
    });
    acknowledgeSettingsOpenIntent(intent.id);
  }, [intent.id, hostId, pick, scope.host?.name]);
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
    useSettingsHostScopeStore
      .getState()
      .editHost(environmentPickValue(target), outcome.host);
    acknowledgeSettingsOpenIntent(intent.id);
  }, [acts, intent, outcome, pick, source]);
  const again = retryStatus ?? (failed ? retry : null);
  return (
    <Placement
      pending={outcome?.kind !== "abandon" && again === null}
      retry={again}
    />
  );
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
