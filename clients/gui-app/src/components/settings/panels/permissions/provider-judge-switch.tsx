/**
 * Docs: see ../../SETTINGS.md (Providers ▸ Permissions).
 * Update that file whenever this settings surface changes.
 */
import { useState, type ReactNode } from "react";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
} from "@traycer/protocol/host/provider-schemas";
import type { AutoJudgeKind } from "@traycer/protocol/host/auto-mode/contracts";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import {
  useHostMethodSchemaVersion,
  useHostMethodSupport,
} from "@/hooks/host/use-host-supports-method";
import { useProvidersSetAutoJudge } from "@/hooks/providers/use-providers-set-auto-judge-mutation";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import { useGuiHarnessesQuery } from "@/hooks/harnesses/use-gui-harness-catalog";
import {
  providerAutoJudgeFor,
  providersListReportsAutoJudge,
} from "@/lib/providers/provider-auto-judge";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";

const LINE_CLASSNAME = "text-ui-sm text-muted-foreground";

/**
 * Provider Permissions owns the switch. Judge only points here.
 * Read and write through the same Settings host binding. Wait for the
 * catalog and write verdict to avoid flashing a read-only message.
 *
 * Check native support, read and write independently. A catalog can report
 * `nativeAutoJudge` without `providers.setAutoJudge` support. Older
 * `providers.list` versions default to `traycer` regardless of the stored
 * choice, so displaying that default could mislead.
 */
export function ProviderJudgeSwitch(props: {
  readonly state: ProviderCliState;
}): ReactNode {
  const providerId = props.state.providerId;
  const canEdit = useCanEditConfiguration();
  const hostId = useAddressableHostId();
  const setAutoJudgeSupported = useHostMethodSupport(
    hostId,
    "providers.setAutoJudge",
  );
  const judgeReadable = providersListReportsAutoJudge(
    useHostMethodSchemaVersion(hostId, "providers.list"),
  );
  const harnessesQuery = useGuiHarnessesQuery({
    enabled: true,
    subscribed: true,
  });
  // Resolved before the mutation: the write's scope is keyed by it and fixed
  // for the life of the observer.
  const harnessId = providerIdToGuiHarnessId(providerId);
  const setAutoJudge = useProvidersSetAutoJudge(harnessId);
  const stored = providerAutoJudgeFor(props.state);
  // Derive the echo during render so the host wins as soon as the stored
  // value changes or providers.list advances dataUpdatedAt, even with
  // identical data. A rejected write clears the echo directly.
  const [echo, setEcho] = useState<{
    readonly chosen: AutoJudgeKind;
    readonly against: AutoJudgeKind;
    readonly seenAt: number;
  } | null>(null);
  // SUBSCRIBED: what this reads is `isFetching` and `dataUpdatedAt` - the
  // LANDING itself - and an unsubscribed observer is never told of it.
  const providersQuery = useProvidersList({
    enabled: true,
    subscribed: true,
  });
  const providersUpdatedAt = providersQuery.dataUpdatedAt;
  // Locked through the authoritative REFRESH, not just the write: the mutation
  // reports success while the `providers.list` refetch it triggered is still
  // in flight, and a second pick in that window lets the first write's read
  // retire the second's echo and present the superseded choice as current.
  const settling = setAutoJudge.isPending || providersQuery.isFetching;
  const value =
    echo !== null &&
    echo.against === stored &&
    echo.seenAt === providersUpdatedAt
      ? echo.chosen
      : stored;

  const harnesses = harnessesQuery.data?.harnesses;
  if (harnesses === undefined) return null;
  if (setAutoJudgeSupported === null) return null;
  const hasNativeJudge = harnesses.some(
    (harness) => harness.id === harnessId && harness.nativeAutoJudge,
  );
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];

  if (!hasNativeJudge) {
    return (
      <p className={LINE_CLASSNAME} data-testid="provider-auto-judge-readonly">
        Reviewed by Traycer&apos;s judge. Change it under Permissions.
      </p>
    );
  }
  if (!judgeReadable) {
    return (
      <p
        className={LINE_CLASSNAME}
        data-testid="provider-auto-judge-unreadable"
      >
        This host can&apos;t report who reviews {providerName}
        &apos;s commands. Update it to see and change this.
      </p>
    );
  }
  const current =
    value === "provider" ? `${providerName}'s classifier` : "Traycer's judge";
  if (!setAutoJudgeSupported) {
    return (
      <p
        className={LINE_CLASSNAME}
        data-testid="provider-auto-judge-unsupported"
      >
        {current}. This host can&apos;t change it; update it to choose.
      </p>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <Select
          value={value}
          disabled={settling || !canEdit}
          onValueChange={(next) => {
            if (!canEdit) return;
            // Radix hands back a plain string; only the two members this
            // control renders may reach the wire.
            if (next !== "traycer" && next !== "provider") return;
            if (next === value) return;
            setEcho({
              chosen: next,
              against: stored,
              seenAt: providersUpdatedAt,
            });
            setAutoJudge.mutate(
              { harnessId, autoJudge: next },
              // A refused write leaves the stored value where it was; the
              // toast says what happened and this puts the control back.
              { onError: () => setEcho(null) },
            );
          }}
        >
          <SelectTrigger
            aria-label={`Who reviews ${providerName}'s commands`}
            className="w-full min-w-0"
            data-testid="provider-auto-judge-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="traycer">Traycer&apos;s judge</SelectItem>
            <SelectItem value="provider">
              {providerName}&apos;s classifier
            </SelectItem>
          </SelectContent>
        </Select>
        {settling ? <MutedAgentSpinner /> : null}
      </div>
      {/* What the selected reviewer does. Said here because this is the
          switch's only home; the Judge tab only points to it. */}
      <p className={LINE_CLASSNAME} data-testid="provider-auto-judge-help">
        {value === "provider"
          ? "Faster and free, but your rules don't apply to it, and it replaces Traycer's judge for this provider's conversations."
          : "Uses Traycer's judge and your rules from Permissions."}
      </p>
    </div>
  );
}
