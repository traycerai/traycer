import { useRef, useLayoutEffect, type ReactNode } from "react";
import { environmentPickValue } from "@/lib/settings-environment-pages";
import { useSettingsHostEntry } from "../host-scope/use-settings-host-entry";
import { useConfigurationSource } from "./configuration-source";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import {
  PLACING_HOST,
  useSettingsHostScopeStore,
} from "@/stores/settings/settings-host-scope-store";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

export function HostSettingsEntry({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  const pending = useSettingsHostScopeStore((s) => s.pendingHostId);
  const editing = useSettingsHostScopeStore((s) => s.editing);
  const source = useConfigurationSource();
  const pick = useEnvironmentPick();
  if (pending !== null) return <NamedComputer />;
  if (
    editing === PLACING_HOST ||
    (source.kind === "host" &&
      editing !== null &&
      (pick.kind !== "local" || editing !== environmentPickValue(pick)))
  )
    return <Placement pending={pick.kind === "unresolved"} retry={null} />;
  return children;
}

function NamedComputer(): ReactNode {
  const entry = useSettingsHostEntry();
  // A link may encounter a cached refusal. Give this request one fresh
  // status read, then leave further attempts to the person.
  const cached = useRef(entry.retryStatus);
  useLayoutEffect(() => {
    const retry = cached.current;
    cached.current = null;
    retry?.();
  }, []);
  const retry = entry.retryStatus ?? (entry.failed ? entry.retry : null);
  const pending = entry.undecided && retry === null;
  return (
    <Placement pending={pending} retry={retry} unavailableRetry={entry.retry} />
  );
}

function Placement({
  pending,
  retry,
  unavailableRetry,
}: {
  readonly pending: boolean;
  readonly unavailableRetry?: () => void;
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
      {retry === null
        ? "This host isn’t available. Choose another host."
        : "Can't reach"}{" "}
      {retry !== null || unavailableRetry !== undefined ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={retry ?? unavailableRetry}
        >
          Try again
        </Button>
      ) : null}
    </p>
  );
}
