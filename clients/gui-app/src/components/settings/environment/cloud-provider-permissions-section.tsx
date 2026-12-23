import { useEffect, useRef, useState, type ReactNode } from "react";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type {
  HostOverrideRow,
  HostOverrideSummaryHostRead,
  HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  OVERRIDE_WRITE_FAILED,
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import {
  ENVIRONMENT_ITEM_WRITE_FAILED,
  providerAutoJudgeValueSchema,
  readProviderAutoJudge,
  usePutProviderEnvironmentItemMutation,
} from "@/hooks/environment/use-provider-environment-items";
import { cn } from "@/lib/utils";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  typedWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { UsedByHostsLabel } from "./environment-host-controls";
import { HostValueSource, UseDefaultButton } from "./host-value-source";
import {
  diffingHostIdsFor,
  providerHasNativeAutoJudge,
  type EnvironmentOverrideHost,
} from "./environment-host-controls-model";

export type CloudProviderPermissionsMode =
  | {
      readonly kind: "environment";
      readonly hosts: readonly EnvironmentOverrideHost[];
      readonly summary: readonly HostOverrideSummaryHostRead[] | undefined;
    }
  | {
      readonly kind: "host";
      readonly hostId: string;
      readonly hostDisplayName: string;
      readonly environmentName: string;
      readonly overrideRow: HostOverrideRow | null;
      readonly focusJudge: boolean;
    };

function resolveHostAutoJudgeValue(
  overrideRow: HostOverrideRow | null,
): "traycer" | "provider" | null {
  if (overrideRow === null) return null;
  const parsed = providerAutoJudgeValueSchema.safeParse(overrideRow.value);
  return parsed.success ? parsed.data.autoJudge : null;
}

function judgeName(
  value: "traycer" | "provider",
  providerName: string,
): string {
  return value === "traycer"
    ? "Traycer’s judge"
    : `${providerName}’s classifier`;
}

function NativeAutoJudgeControls(props: {
  readonly providerName: string;
  readonly value: "traycer" | "provider";
  readonly environmentValue: "traycer" | "provider";
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly mode: CloudProviderPermissionsMode;
  readonly diffingIds: readonly string[];
  readonly isOverridden: boolean;
  readonly onChange: (next: string) => void;
  readonly onResetHostOverride: () => void;
}): ReactNode {
  const {
    providerName,
    value,
    canEdit,
    pending,
    mode,
    diffingIds,
    isOverridden,
  } = props;
  const judgeLabel = `Who reviews ${providerName}'s commands`;
  const judgeRef = useRef<HTMLButtonElement>(null);
  const judgeGroupRef = useRef<HTMLDivElement>(null);
  const focusJudge = mode.kind === "host" && mode.focusJudge;
  useEffect(() => {
    if (!focusJudge) return;
    const target = judgeRef.current?.disabled
      ? judgeGroupRef.current
      : judgeRef.current;
    target?.scrollIntoView({ block: "nearest" });
    target?.focus();
  }, [focusJudge]);
  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <div
        ref={judgeGroupRef}
        role="group"
        tabIndex={-1}
        aria-label={judgeLabel}
        className="flex min-w-0 items-center gap-2"
      >
        <Select
          value={value}
          disabled={pending || !canEdit}
          onValueChange={props.onChange}
        >
          <SelectTrigger
            ref={judgeRef}
            aria-label={judgeLabel}
            className="w-full min-w-0"
            data-testid="provider-auto-judge-select"
          >
            <SelectValue>
              {value === "provider"
                ? `${providerName}'s classifier`
                : "Traycer's judge"}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="traycer">
              Traycer review — Uses your rules
            </SelectItem>
            <SelectItem value="provider">
              {providerName} review — No extra charge, ignores your Traycer
              rules
            </SelectItem>
          </SelectContent>
        </Select>
        {pending ? <MutedAgentSpinner /> : null}
      </div>
      <p
        className="text-ui-sm text-muted-foreground"
        data-testid="provider-auto-judge-help"
      >
        {value === "provider"
          ? "Faster and free, but your rules don't apply to it, and it replaces Traycer's judge for this provider's conversations."
          : "Uses Traycer's judge and your rules from Permissions."}
      </p>
      {mode.kind === "environment" ? (
        <UsedByHostsLabel
          hosts={mode.hosts}
          diffingHostIds={mode.summary === undefined ? null : diffingIds}
          row={null}
          className={undefined}
        />
      ) : null}
      {mode.kind === "host" ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <HostValueSource
            kind={isOverridden ? "overridden" : "inherited"}
            environmentName={mode.environmentName}
            className={undefined}
          />
          {canEdit && isOverridden ? (
            <UseDefaultButton
              hostName={mode.hostDisplayName}
              environmentName={mode.environmentName}
              settingName={judgeLabel}
              current={{ text: judgeName(value, providerName), mono: false }}
              fallback={{
                text: judgeName(props.environmentValue, providerName),
                mono: false,
              }}
              confirmLabel={null}
              disabled={pending}
              onConfirm={props.onResetHostOverride}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function CloudProviderPermissionsSection(props: {
  readonly environmentId: string;
  readonly providerId: ProviderId;
  readonly items: readonly ConfigurationItem[];
  readonly canEdit: boolean;
  readonly mode: CloudProviderPermissionsMode;
}): ReactNode {
  const { environmentId, providerId, items, canEdit, mode } = props;
  const { openSettings } = useSystemTabModalActions();
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const harnessId = harnessIdOfProvider(providerId);
  const hasNative = providerHasNativeAutoJudge(providerId);

  const envRead = readProviderAutoJudge(items, providerId);
  const hostOverrideRow = mode.kind === "host" ? mode.overrideRow : null;
  const hostValue = resolveHostAutoJudgeValue(hostOverrideRow);
  const value = hostValue ?? envRead.value;
  const isOverridden = mode.kind === "host" && hostValue !== null;

  const putEnv = usePutProviderEnvironmentItemMutation();
  const putHost = usePutHostOverrideMutation();
  const deleteHost = useDeleteHostOverrideMutation();
  const pending = putEnv.isPending || putHost.isPending || deleteHost.isPending;

  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const hostFeedback = {
    onSuccess: (answer: HostOverrideWriteAnswer) =>
      setIssue(
        answer.outcome === "host_not_bound"
          ? { kind: "refused", line: OVERRIDE_WRITE_FAILED }
          : typedWriteIssue(answer, OVERRIDE_WRITE_FAILED),
      ),
    onError: () => setIssue({ kind: "refused", line: OVERRIDE_WRITE_FAILED }),
  };

  const diffingIds =
    mode.kind === "environment" && hasNative
      ? diffingHostIdsFor(mode.summary, {
          kinds: ["provider_auto_judge"],
          exactKey: harnessId,
          keyPrefix: null,
          keys: null,
          envOs: null,
        })
      : [];

  const handleChange = (next: string): void => {
    if (!canEdit || (next !== "traycer" && next !== "provider")) return;
    if (next === value) return;
    if (mode.kind === "environment") {
      putEnv.mutate(
        {
          environmentId,
          kind: "provider_auto_judge",
          key: harnessId,
          value: { autoJudge: next },
          revision: envRead.item?.revision ?? null,
        },
        {
          onSuccess: (answer) => setIssue(configurationWriteIssue(answer)),
          onError: () =>
            setIssue({ kind: "refused", line: ENVIRONMENT_ITEM_WRITE_FAILED }),
        },
      );
      return;
    }
    // Back at the environment's reviewer, the host follows the environment again.
    if (hostOverrideRow !== null && next === envRead.value) {
      deleteHost.mutate(
        {
          environmentId,
          hostId: mode.hostId,
          kind: "provider_auto_judge",
          key: harnessId,
          revision: hostOverrideRow.revision,
        },
        hostFeedback,
      );
      return;
    }
    putHost.mutate(
      {
        environmentId,
        hostId: mode.hostId,
        kind: "provider_auto_judge",
        key: harnessId,
        value: { autoJudge: next },
        revision: hostOverrideRow?.revision ?? null,
      },
      hostFeedback,
    );
  };

  const resetHostOverride = (): void => {
    if (mode.kind !== "host" || hostOverrideRow === null || !canEdit) return;
    deleteHost.mutate(
      {
        environmentId,
        hostId: mode.hostId,
        kind: "provider_auto_judge",
        key: harnessId,
        revision: hostOverrideRow.revision,
      },
      hostFeedback,
    );
  };

  return (
    <div
      data-host-override-row={isOverridden ? "" : undefined}
      className={cn(
        "flex flex-col items-start gap-2 rounded-lg border border-border/60 p-3",
        isOverridden && "pl-4",
      )}
      data-testid="cloud-provider-permissions-card"
    >
      <p className="flex flex-wrap items-center gap-2 text-ui-sm font-medium text-foreground">
        Who reviews {providerName}&apos;s commands
        <Badge variant="muted" size="xs">
          Experimental
        </Badge>
      </p>

      {!hasNative ? (
        <p
          className="text-ui-sm text-muted-foreground"
          data-testid="provider-auto-judge-readonly"
        >
          Reviewed by Traycer&apos;s judge. Change it under Permissions.
        </p>
      ) : (
        <NativeAutoJudgeControls
          providerName={providerName}
          value={value}
          environmentValue={envRead.value}
          canEdit={canEdit}
          pending={pending}
          mode={mode}
          diffingIds={diffingIds}
          isOverridden={isOverridden}
          onChange={handleChange}
          onResetHostOverride={resetHostOverride}
        />
      )}

      <ConfigurationWriteFeedback issue={issue} />
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        data-testid="provider-auto-judge-all-settings"
        onClick={() =>
          openSettings({
            section: "permissions",
            resetToGeneral: false,
            tab: "judge",
            draft: null,
            hostId: null,
          })
        }
      >
        All permission settings
      </Button>
    </div>
  );
}
