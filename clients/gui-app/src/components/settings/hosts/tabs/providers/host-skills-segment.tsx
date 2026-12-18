import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { z } from "zod";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import { ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import {
  readSkillProviderToggle,
  skillProviderToggleValueSchema,
} from "@/hooks/environment/use-provider-environment-items";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import {
  mapProvidersListToSkills,
  type SkillsListData,
} from "@/hooks/providers/native-response-map";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import type { HostRpcRegistry } from "@/lib/host";
import { nativeSkillsListParams } from "@/lib/query-keys/providers-native-query-keys";
import type { ListedSkill } from "@/lib/skill-store/skill-store-answers";
import { AntigravityAccountScopeBar } from "@/components/settings/panels/antigravity-account-scope-bar";
import type {
  AntigravityAccountSelection,
  AntigravityAccountTabContext,
} from "@/components/settings/panels/antigravity-account-selection";
import { cn } from "@/lib/utils";
import type { HostLiveReadiness } from "./use-host-live-readiness";

const hostSkillValueSchema = z.object({
  enabled: z.boolean().optional(),
  description: z.string().optional(),
});

function resolveEffectiveSkillToggle(
  overrideRow: HostOverrideRow | null,
  envDefaultEnabled: boolean | null,
): boolean {
  if (overrideRow !== null) {
    const parsed = skillProviderToggleValueSchema.safeParse(overrideRow.value);
    if (parsed.success) return parsed.data.enabled;
  }
  return envDefaultEnabled ?? true;
}

function EnvSkillHostCard(props: {
  readonly skill: ListedSkill;
  readonly isCloudHost: boolean;
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrideRow: HostOverrideRow | null;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onToggle: (checked: boolean) => void;
  readonly onReset: (revision: string) => void;
}): ReactNode {
  const { skill, isCloudHost, overrideRow, canEdit, pending } = props;
  const name = skill.inUse?.name ?? skill.builtIn?.name ?? skill.skillId;
  const description = skill.inUse?.description ?? "";
  const suffix = `store:${skill.skillId}`;
  const envToggle = readSkillProviderToggle(
    props.envItems,
    props.providerId,
    suffix,
  );
  const effectiveEnabled = resolveEffectiveSkillToggle(
    overrideRow,
    envToggle.enabled,
  );

  return (
    <li
      data-host-override-row={overrideRow !== null ? "" : undefined}
      className={cn(
        "flex w-full flex-col gap-2 rounded-lg border border-border/60 px-3 py-2.5",
        overrideRow !== null && "pl-4",
      )}
      data-testid={`host-skill-card-${skill.skillId}`}
    >
      <div className="flex w-full items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui-sm font-medium text-foreground">
            {name}
          </span>
          {description.length > 0 ? (
            <span className="truncate text-ui-xs text-muted-foreground">
              {description}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Badge variant="secondary" size="xs">
            {isCloudHost ? props.environmentName : "Local"}
          </Badge>
          <Switch
            checked={effectiveEnabled}
            disabled={!canEdit || pending || !isCloudHost}
            aria-label={`${name} for ${props.providerName} on ${props.hostDisplayName}`}
            onCheckedChange={props.onToggle}
          />
        </div>
      </div>
      {overrideRow !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <span data-host-override-only-tag="">
            {props.providerName} on {props.hostDisplayName} only
          </span>
          {canEdit && isCloudHost ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => props.onReset(overrideRow.revision)}
            >
              Use {props.environmentName}&apos;s value
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function AddedSkillHostCard(props: {
  readonly row: HostOverrideRow;
  readonly prefix: string;
  readonly isCloudHost: boolean;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onToggle: (
    checked: boolean,
    existing: z.infer<typeof hostSkillValueSchema>,
  ) => void;
  readonly onRemove: () => void;
}): ReactNode {
  const { row, isCloudHost, canEdit, pending } = props;
  const name = row.key.slice(props.prefix.length);
  const parsed = hostSkillValueSchema.safeParse(row.value);
  const existingData = parsed.success ? parsed.data : {};
  const enabled = existingData.enabled ?? true;

  return (
    <li
      data-host-override-row=""
      className="flex w-full flex-col gap-2 rounded-lg border border-border/60 py-2.5 pr-3 pl-4"
    >
      <div className="flex w-full items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui-sm font-medium text-foreground">
            {name}
          </span>
          <span className="truncate text-ui-xs text-muted-foreground">
            In {props.providerName}&apos;s skills folder
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Badge variant="secondary" size="xs">
            {props.providerName}
          </Badge>
          <Switch
            checked={enabled}
            disabled={!canEdit || pending || !isCloudHost}
            aria-label={`${name} for ${props.providerName} on ${props.hostDisplayName}`}
            onCheckedChange={(checked) => props.onToggle(checked, existingData)}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span data-host-override-only-tag="">
          {props.providerName} on {props.hostDisplayName} only
        </span>
        {canEdit && isCloudHost ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={props.onRemove}
          >
            Remove
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function HostSkillInlineAddForm(props: {
  readonly addName: string;
  readonly pending: boolean;
  readonly onChange: (value: string) => void;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border/60 p-3">
      <Input
        ref={inputRef}
        value={props.addName}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") props.onCommit();
        }}
        placeholder="Name"
        aria-label="Skill name"
        size="sm"
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1"
      />
      <Button
        type="button"
        size="sm"
        disabled={props.pending || props.addName.trim().length === 0}
        onClick={props.onCommit}
      >
        Add
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={props.onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function HostSkillAddSection(props: {
  readonly isCloudHost: boolean;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly offlineNote: string | null;
  readonly onAddSkill: (trimmedName: string, onDone: () => void) => void;
}): ReactNode {
  const [adding, setAdding] = useState(false);
  const [addName, setAddName] = useState("");
  const commit = (): void => {
    const trimmed = addName.trim();
    if (trimmed.length === 0) return;
    props.onAddSkill(trimmed, () => {
      setAdding(false);
      setAddName("");
    });
  };
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-xs text-muted-foreground">
          Applies to every folder on this host.
        </p>
        <Button
          type="button"
          variant={props.isCloudHost ? "outline" : "default"}
          size="sm"
          disabled={!props.canEdit || props.pending}
          data-testid="host-add-skill-button"
          onClick={() => setAdding(true)}
        >
          <Plus className="size-3.5" aria-hidden />
          Add skill
        </Button>
      </div>

      {props.offlineNote !== null ? (
        <p
          className="text-ui-xs text-muted-foreground"
          data-testid="host-skills-offline-note"
        >
          {props.offlineNote}
        </p>
      ) : null}

      {adding ? (
        <HostSkillInlineAddForm
          addName={addName}
          pending={props.pending}
          onChange={setAddName}
          onCommit={commit}
          onCancel={() => {
            setAdding(false);
            setAddName("");
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Full-width combined Host Skills cards:
 * - Environment Skill Store skills (cloud-authoritative, works offline/suspended)
 * - Host-added `host_skill` overrides (cloud-authoritative)
 * - Live local provider-folder skills (ONLY when host is online/awake, zero wakes!)
 */
export function HostSkillsSegment(props: {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrides: readonly HostOverrideRow[];
  readonly readiness: HostLiveReadiness;
  readonly antigravityContext: AntigravityAccountTabContext | null;
  readonly antigravitySelection: AntigravityAccountSelection | null;
}): ReactNode {
  const {
    environmentId,
    hostId,
    hostDisplayName,
    environmentName,
    providerId,
    canEdit,
    envItems,
    overrides,
    readiness,
    antigravityContext,
    antigravitySelection,
  } = props;
  const isCloudHost = environmentId !== null;
  const harnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const prefix = `${harnessId}:`;

  const envSkillsQuery = useSkillListQuery(environmentId);
  const account = antigravitySelection?.account ?? null;
  const requiresAccountFloor =
    account !== null || providerId === "antigravity";

  // Strictly host-live: disabled when offline or suspended (zero dials/wakes).
  const localSkillsQuery = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    SkillsListData
  >({
    cacheKeyIdentity: ["providers", "native", "skills"],
    client: readiness.client,
    method: "providers.list",
    params: nativeSkillsListParams({
      providerId,
      scope: "global",
      workspaceRoot: null,
      account,
    }),
    requiredHostMethodVersion: () =>
      requiresAccountFloor
        ? ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION
        : null,
    mapResponse: ({ response }) => mapProvidersListToSkills({ response }),
    options: {
      enabled: readiness.liveReadable && readiness.client !== null,
      staleTime: 30_000,
      poll: false,
    },
  });

  const putOverride = usePutHostOverrideMutation();
  const deleteOverride = useDeleteHostOverrideMutation();
  const pending = putOverride.isPending || deleteOverride.isPending;

  const toggleOverrideBySuffix = useMemo(() => {
    const map = new Map<string, HostOverrideRow>();
    for (const row of overrides) {
      if (row.kind === "skill_provider_toggle" && row.key.startsWith(prefix)) {
        map.set(row.key.slice(prefix.length), row);
      }
    }
    return map;
  }, [overrides, prefix]);

  const addedSkills = useMemo(
    () =>
      overrides
        .filter((row) => row.kind === "host_skill" && row.key.startsWith(prefix))
        .sort((a, b) => a.key.localeCompare(b.key)),
    [overrides, prefix],
  );

  const envSkills = (envSkillsQuery.data?.skills ?? []).filter(
    (skill) => skill.inUse !== null || skill.builtIn !== null,
  );

  const localFolderSkills = readiness.liveReadable
    ? (localSkillsQuery.data?.skills ?? [])
    : [];

  const addHostSkill = (trimmed: string, onDone: () => void): void => {
    if (!canEdit || environmentId === null || trimmed.length === 0) return;
    putOverride.mutate(
      {
        environmentId,
        hostId,
        kind: "host_skill",
        key: `${prefix}${trimmed}`,
        value: { enabled: true },
        revision: null,
      },
      {
        onSuccess: (answer) => {
          if (answer.outcome === "saved") onDone();
        },
      },
    );
  };

  return (
    <div className="flex flex-col gap-3" data-testid="host-skills-segment">
      {antigravityContext !== null && antigravitySelection !== null ? (
        <AntigravityAccountScopeBar
          context={antigravityContext}
          selection={antigravitySelection}
          surfaceLabel="skills"
          listOnly={!canEdit}
        />
      ) : null}

      <HostSkillAddSection
        isCloudHost={isCloudHost}
        canEdit={canEdit}
        pending={pending}
        offlineNote={!readiness.liveReadable ? readiness.offlineNote : null}
        onAddSkill={addHostSkill}
      />

      <ul className="flex w-full flex-col gap-2">
        {envSkills.map((skill) => {
          const suffix = `store:${skill.skillId}`;
          const overrideRow = toggleOverrideBySuffix.get(suffix) ?? null;
          return (
            <EnvSkillHostCard
              key={skill.skillId}
              skill={skill}
              isCloudHost={isCloudHost}
              providerId={providerId}
              providerName={providerName}
              hostDisplayName={hostDisplayName}
              environmentName={environmentName}
              envItems={envItems}
              overrideRow={overrideRow}
              canEdit={canEdit}
              pending={pending}
              onToggle={(checked) => {
                if (environmentId === null) return;
                putOverride.mutate({
                  environmentId,
                  hostId,
                  kind: "skill_provider_toggle",
                  key: `${prefix}${suffix}`,
                  value: { enabled: checked },
                  revision: overrideRow?.revision ?? null,
                });
              }}
              onReset={(revision) => {
                if (environmentId === null) return;
                deleteOverride.mutate({
                  environmentId,
                  hostId,
                  kind: "skill_provider_toggle",
                  key: `${prefix}${suffix}`,
                  revision,
                });
              }}
            />
          );
        })}

        {addedSkills.map((row) => (
          <AddedSkillHostCard
            key={`added:${row.key}`}
            row={row}
            prefix={prefix}
            isCloudHost={isCloudHost}
            providerName={providerName}
            hostDisplayName={hostDisplayName}
            canEdit={canEdit}
            pending={pending}
            onToggle={(checked, existing) => {
              if (environmentId === null) return;
              putOverride.mutate({
                environmentId,
                hostId,
                kind: "host_skill",
                key: row.key,
                value: { ...existing, enabled: checked },
                revision: row.revision,
              });
            }}
            onRemove={() => {
              if (environmentId === null) return;
              deleteOverride.mutate({
                environmentId,
                hostId,
                kind: "host_skill",
                key: row.key,
                revision: row.revision,
              });
            }}
          />
        ))}

        {localFolderSkills.map((skill) => (
          <li
            key={`local:${skill.name}`}
            className="flex w-full flex-col gap-2 rounded-lg border border-border/60 px-3 py-2.5"
            data-testid={`host-local-skill-${skill.name}`}
          >
            <div className="flex w-full items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-ui-sm font-medium text-foreground">
                  {skill.name}
                </span>
                <span className="truncate text-ui-xs text-muted-foreground">
                  {skill.description ?? `In ${providerName}'s skills folder`}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge variant="secondary" size="xs">
                  {isCloudHost ? providerName : "Local"}
                </Badge>
              </div>
            </div>
            {isCloudHost ? (
              <div className="flex flex-wrap items-center gap-2">
                <span data-host-override-only-tag="">
                  {providerName} on {hostDisplayName} only
                </span>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
