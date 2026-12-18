import { useState, type ReactNode } from "react";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { PROVIDERS } from "@/components/settings/panels/providers-settings.definitions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import { configurationPackValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  useCanEditConfiguration,
  useCanEditConfigurationNow,
  useConfigurationSource,
} from "./configuration-source";

interface PackPolicyValue {
  readonly pinnedVersion: string | null;
  readonly autoDownload: boolean;
}

const DEFAULT_PACK_POLICY: PackPolicyValue = {
  pinnedVersion: null,
  autoDownload: true,
};

/**
 * Environment CLI is one selected row: Managed, plus the pack version.
 * A path belongs to one computer, so this table has no path field and no
 * PATH or custom-binary candidates. Automatic updates are the Updates group
 * under the table, not a second column.
 */
function ManagedCliRow(props: {
  readonly providerName: string;
  readonly version: ReactNode;
  readonly trailing: ReactNode;
  readonly radioDisabled: boolean;
}): ReactNode {
  return (
    <div
      className="overflow-hidden rounded-lg border border-border/60"
      data-testid="environment-cli-managed"
    >
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(8rem,auto)_auto] items-center gap-2 border-b border-border/60 px-3 py-2 text-ui-xs font-medium text-muted-foreground">
        <span />
        <span>Path</span>
        <span className="text-right">Version</span>
        <span />
      </div>
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(8rem,auto)_auto] items-center gap-2 px-3 py-2.5 text-ui-sm">
        <input
          type="radio"
          name="environment-cli-managed"
          checked
          disabled={props.radioDisabled}
          aria-label={`Managed ${props.providerName} CLI`}
          onChange={() => undefined}
        />
        <span className="font-medium text-foreground">Managed</span>
        {props.version}
        {props.trailing}
      </div>
    </div>
  );
}

function readPackPolicy(item: ConfigurationItem | null): PackPolicyValue {
  if (item === null) return DEFAULT_PACK_POLICY;
  return configurationPackValueSchema.parse(item.value);
}

/** A cloud revision that arrived after the one this editor last accepted. */
function revisionIsNewer(
  next: number | null,
  known: number | null,
): boolean {
  if (next === null) return false;
  if (known === null) return true;
  return next > known;
}

function ManagedVersionEditor(props: {
  readonly providerName: string;
  readonly packId: string;
  readonly initialVersion: string;
  readonly busy: boolean;
  readonly saving: boolean;
  readonly onSave: (pinnedVersion: string | null) => void;
}): ReactNode {
  const [version, setVersion] = useState(props.initialVersion);
  const changed = version !== props.initialVersion;
  return (
    <ManagedCliRow
      providerName={props.providerName}
      radioDisabled={props.busy}
      version={
        <Input
          aria-label={`${props.packId} pinned version`}
          placeholder="Latest"
          value={version}
          onChange={(event) => setVersion(event.target.value)}
          disabled={props.busy}
        />
      }
      trailing={
        <Button
          type="button"
          size="sm"
          disabled={!changed || props.busy}
          onClick={() => props.onSave(version.trim() || null)}
        >
          Save{props.saving ? <MutedAgentSpinner /> : null}
        </Button>
      }
    />
  );
}

function PackUpdatesGroup(props: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}): ReactNode {
  return (
    <SettingsGroup
      group={PROVIDERS.definitions.packUpdates}
      showTitle
      tone="default"
      dataTestId="environment-pack-updates-group"
      fill={false}
    >
      <SettingsRow
        row={PROVIDERS.definitions.packUpdatesAutoDownload}
        status={null}
        control={
          <div className="flex items-center gap-2">
            {props.pending ? <MutedAgentSpinner /> : null}
            <Switch
              checked={props.checked}
              disabled={props.disabled}
              aria-label="Download updates automatically"
              data-testid="environment-pack-updates-switch"
              onCheckedChange={props.onCheckedChange}
            />
          </div>
        }
      />
    </SettingsGroup>
  );
}

export function TeamPackItem(props: {
  readonly providerName: string;
  readonly packId: string;
  readonly item: ConfigurationItem | null;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const mayWrite = useCanEditConfigurationNow();
  const { put } = useConfigurationItemMutations();
  const slot = useWriteSlot<"version" | "updates">();
  const saved = readPackPolicy(props.item);
  const [accepted, setAccepted] = useState(() => ({
    value: saved,
    revision: props.item?.revision ?? null,
  }));
  const itemRevision = props.item?.revision ?? null;
  const propsAreNewer = revisionIsNewer(itemRevision, accepted.revision);
  const stored = propsAreNewer ? saved : accepted.value;
  const revision = propsAreNewer ? itemRevision : accepted.revision;
  const pending = slot.holder !== null;

  // Save sends the stored autoDownload; the switch sends the stored pin.
  // Each press therefore leaves the other control's unsaved draft unsent.
  const write = (kind: "version" | "updates", sent: PackPolicyValue): void => {
    const release = slot.take(kind);
    if (release === null) return;
    if (!mayWrite() || source.kind !== "pool") {
      release();
      return;
    }
    const environmentId = source.environmentId;
    void (async () => {
      try {
        if (!mayWrite()) return;
        const result = await put.mutateAsync({
          environmentId,
          kind: "pack_policy",
          key: props.packId,
          os: null,
          value: {
            pinnedVersion: sent.pinnedVersion,
            autoDownload: sent.autoDownload,
          },
          revision,
          from: null,
        });
        if (result.outcome === "saved") {
          setAccepted({
            value: sent,
            revision: result.revision ?? revision,
          });
        }
        props.onOutcome(result);
      } catch {
        // useEnvironmentCloudMutation already reports the failure.
      } finally {
        release();
      }
    })();
  };

  return (
    <>
      {canEdit ? (
        <ManagedVersionEditor
          key={stored.pinnedVersion}
          providerName={props.providerName}
          packId={props.packId}
          initialVersion={stored.pinnedVersion ?? ""}
          busy={pending}
          saving={slot.holder === "version"}
          onSave={(pinnedVersion) => {
            write("version", {
              pinnedVersion,
              autoDownload: stored.autoDownload,
            });
          }}
        />
      ) : (
        <PackPolicyReadout
          providerName={props.providerName}
          pinnedVersion={stored.pinnedVersion}
        />
      )}
      <PackUpdatesGroup
        checked={stored.autoDownload}
        disabled={!canEdit || pending}
        pending={slot.holder === "updates"}
        onCheckedChange={(checked) => {
          write("updates", {
            pinnedVersion: stored.pinnedVersion,
            autoDownload: checked,
          });
        }}
      />
    </>
  );
}

export function PackPolicyReadout(props: {
  readonly providerName: string;
  readonly pinnedVersion: string | null;
}): ReactNode {
  return (
    <ManagedCliRow
      providerName={props.providerName}
      radioDisabled
      version={
        <span className="text-right font-mono text-ui-xs text-muted-foreground">
          {props.pinnedVersion ?? "Latest"}
        </span>
      }
      trailing={<span />}
    />
  );
}
