import { environmentMutationKeys } from "@/lib/query-keys";
import { useConfigurationSaving } from "@/hooks/environment/team/use-configuration-saving";
import { useId, useState, type ReactNode } from "react";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { SandboxPeriodInput } from "@/components/hosts/sandbox-period-input";
import { SandboxSizeOption } from "@/components/hosts/sandbox-size-option";
import { mayChangeConfiguration } from "@/components/settings/environment/configuration-source";
import { configurationWriteIssue } from "@/components/settings/environment/configuration-write-issue";
import { ConfigurationWriteFeedback } from "@/components/settings/environment/configuration-write-feedback";
import { SETTINGS_ROW_STACK } from "@/components/settings/settings-row-layout";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import {
  canChangeNames,
  canChangeSentence,
} from "@/hooks/environment/team/can-change-names";
import { useScopedConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import {
  SANDBOX_DEFAULTS_KEY,
  SANDBOX_DEFAULTS_KIND,
  useConfigurationSandboxDefaults,
  type SandboxDefaultsEnvironment,
  type SandboxDefaultsRead,
} from "@/hooks/sandboxes/use-sandbox-defaults";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import {
  SANDBOX_PERIOD_LABEL,
  sandboxPeriodDraft,
  sandboxPeriodLabel,
  sandboxPeriodMinutes,
  sandboxPeriodRefusal,
  type SandboxPageConfiguration,
  type SandboxPeriodDraft,
  type SandboxPeriodKind,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  configurationShapeOptions,
  configurationStageShape,
  stageGrowth,
  stagePriceLabel,
  stageProviderForShape,
  stageQuotedSize,
  stageShapeDefaults,
  type SandboxConfigurationDefaults,
  type StageShape,
  type StageSize,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  SANDBOXES_CANT_BE_CREATED,
  sandboxGrowthLabel,
  sandboxOsLabel,
  sandboxShapeLabel,
  sentenceCase,
} from "@/lib/sandboxes/sandbox-strings";
import { cn } from "@/lib/utils";

const SIZE_LABEL = "Size";

const SIZE_GROUPS = ["linux", "windows"] as const;

/** The key a configuration's environment is listed under: `personal` or the team id. */
function configurationEnvironmentKey(
  configuration: SandboxPageConfiguration,
): string {
  return configuration.kind === "team" ? configuration.teamId : "personal";
}

/** `Linux · 2 vCPU · 4 GB`. */
function sizeLabel(size: StageSize): string {
  return `${sandboxOsLabel(size.os)} · ${sandboxShapeLabel(size.cpus, size.memoryMb)}`;
}

/** What a read-only size says under its label: what it grows to, and its price. */
function sizeDetail(catalogue: SandboxCatalogue, size: StageSize): string {
  const growth = sandboxGrowthLabel(
    size.cpus,
    size.memoryMb,
    stageGrowth(catalogue, size),
  );
  return [
    growth === null ? null : sentenceCase(growth),
    stagePriceLabel(catalogue, size),
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

/** Who these defaults apply to, over the rows. */
function defaultsScopeSentence(
  configuration: SandboxPageConfiguration,
): string {
  const name =
    configuration.kind === "team" ? configuration.teamName : "Personal";
  return `Used when a new ${name} sandbox starts.`;
}

/** A size's option key, at the same geometry as its quote and saved defaults. */
function sizeKey(catalogue: SandboxCatalogue, size: StageSize): string {
  const provider = stageProviderForShape(catalogue, size);
  const quoted = provider === null ? null : stageQuotedSize(provider, size);
  return `${size.os}:${quoted?.shape.cpus ?? size.cpus}:${quoted?.shape.memoryMb ?? size.memoryMb}:${quoted?.shape.diskMb ?? size.diskMb ?? ""}`;
}

/**
 * What the card shows: the form for one who may edit, else the list, and
 * neither while the item could not be read (the card says so, with Retry).
 */
type DefaultsCardBody =
  | { readonly kind: "unread" }
  | {
      readonly kind: "form";
      readonly catalogue: SandboxCatalogue;
      readonly environmentId: string;
      readonly revision: number | null;
      readonly shape: StageShape;
    }
  | {
      readonly kind: "list";
      /** `null` while the catalogue or the item is read. */
      readonly catalogue: SandboxCatalogue | null;
      readonly shape: StageShape | null;
    };

function defaultsCardBody(
  catalogue: SandboxCatalogue | null,
  environment: SandboxDefaultsEnvironment | null,
  read: SandboxDefaultsRead | null,
): DefaultsCardBody {
  if (read !== null && read.kind === "failed") return { kind: "unread" };
  if (catalogue === null || (read !== null && read.kind === "pending")) {
    return { kind: "list", catalogue: null, shape: null };
  }
  const ready = read === null ? null : read.value;
  const shape = configurationStageShape(catalogue, ready?.defaults ?? null);
  if (
    environment === null ||
    !mayChangeConfiguration(environment.role) ||
    ready === null ||
    shape === null
  ) {
    return { kind: "list", catalogue, shape };
  }
  return {
    kind: "form",
    catalogue,
    environmentId: environment.environmentId,
    revision: ready.revision,
    shape,
  };
}

/**
 * The configuration's defaults for new sandboxes: its shared
 * `sandbox_defaults` item, the built-in defaults while none is set. Editors and
 * admins change them here; readers see the people who can change them. The
 * gear on a New row changes one sandbox only and never shows here.
 */
export function SandboxDefaultsSection(props: {
  readonly configuration: SandboxPageConfiguration;
}): ReactNode {
  const catalogue = useSandboxCatalogue(true).data ?? null;
  const { environment, read } = useConfigurationSandboxDefaults(
    configurationEnvironmentKey(props.configuration),
  );
  const body = defaultsCardBody(catalogue, environment, read);
  const { saving, issue, put } = useDefaultsSave(body, read);
  return (
    <section
      aria-label="Defaults for new sandboxes"
      className="mb-6 flex flex-col gap-3"
      data-testid="sandboxes-defaults"
    >
      <p className="text-ui-sm text-muted-foreground wrap-anywhere">
        {defaultsScopeSentence(props.configuration)}
      </p>
      {environment !== null && !mayChangeConfiguration(environment.role) ? (
        <DefaultsEditors environmentId={environment.environmentId} />
      ) : null}
      {body.kind === "list" ? (
        <SandboxDefaultsList catalogue={body.catalogue} shape={body.shape} />
      ) : null}
      {read !== null && read.kind === "failed" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-ui-sm text-muted-foreground">
            Couldn&apos;t read these defaults.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={read.retry}
          >
            Retry
          </Button>
        </div>
      ) : null}
      {body.kind === "form" ? (
        <SandboxDefaultsForm
          // A save, or a change made elsewhere, resets the form to the value read.
          key={`${body.environmentId}:${body.revision ?? "none"}`}
          catalogue={body.catalogue}
          initialShape={body.shape}
          saving={saving}
          onSave={(defaults) => {
            put.mutate({
              environmentId: body.environmentId,
              kind: SANDBOX_DEFAULTS_KIND,
              key: SANDBOX_DEFAULTS_KEY,
              os: null,
              value: { ...defaults },
              revision: body.revision,
              from: null,
            });
          }}
        />
      ) : null}
      <ConfigurationWriteFeedback issue={issue} />
    </section>
  );
}

// A conflict survives the revision-keyed form it replaces.
function useDefaultsSave(
  body: DefaultsCardBody,
  read: SandboxDefaultsRead | null,
) {
  const { saving, mutationKey } = useConfigurationSaving(
    environmentMutationKeys.configurationItemsPut(),
    {
      environmentId: body.kind === "form" ? body.environmentId : null,
      revision: body.kind === "form" ? body.revision : null,
      item: { kind: SANDBOX_DEFAULTS_KIND, key: SANDBOX_DEFAULTS_KEY },
    },
    read?.kind === "ready" && read.refreshing,
  );
  const { put } = useScopedConfigurationItemMutations(mutationKey);
  const issue =
    put.data === undefined ? null : configurationWriteIssue(put.data);
  return { saving, issue, put };
}

function DefaultsEditors(props: { readonly environmentId: string }): ReactNode {
  const members = useEnvironmentMembersList(props.environmentId, true);
  const names = canChangeNames(members);
  let description: string;
  if (members.isPending) description = "Loading editors and admins…";
  else if (members.isError)
    description = "Couldn't read who can change defaults.";
  else description = canChangeSentence(names, "defaults");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <p
        className="text-ui-sm text-muted-foreground wrap-anywhere"
        data-testid="sandboxes-defaults-editors"
      >
        {description}
      </p>
      {members.isError ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={members.retry}
        >
          Retry members
        </Button>
      ) : null}
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={() => navigateToSettingsSection("members")}
      >
        Members
      </Button>
    </div>
  );
}

/** The rows in one card, over what a save leaves alone and the save itself. */
function DefaultsCard(props: {
  readonly children: ReactNode;
  readonly action: ReactNode;
}): ReactNode {
  return (
    <div className="divide-y divide-border/60 overflow-clip rounded-lg border border-border/60 bg-card/40">
      {props.children}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <p className="text-ui-sm text-muted-foreground">
          Existing sandboxes keep their own settings.
        </p>
        {props.action}
      </div>
    </div>
  );
}

/**
 * One setting: its label left, its value or control right. A control that does
 * not fit beside the longest label takes the next line, in every row alike.
 */
function DefaultsRow(props: {
  readonly label: string;
  /** The control the label names, or `null` where the value is only read. */
  readonly controlId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const { controlId } = props;
  const labelLayout = cn(
    "min-w-[min(100%,10rem)] flex-1",
    SETTINGS_ROW_STACK.label,
  );
  return (
    <div
      className={cn(
        "flex items-start gap-x-6 gap-y-2 px-4 py-3",
        SETTINGS_ROW_STACK.container,
      )}
    >
      {controlId === null ? (
        <span className={cn("text-ui-sm font-medium", labelLayout)}>
          {props.label}
        </span>
      ) : (
        <Label htmlFor={controlId} className={cn("md:min-h-8", labelLayout)}>
          {props.label}
        </Label>
      )}
      <div
        className={cn(
          "flex w-[clamp(18rem,50%,20rem)] max-w-full min-w-0 flex-col gap-1.5",
          SETTINGS_ROW_STACK.control,
          SETTINGS_ROW_STACK.controlLine,
        )}
      >
        {props.children}
      </div>
    </div>
  );
}

/** The defaults as read-only rows, ellipses while they load. */
function SandboxDefaultsList(props: {
  readonly catalogue: SandboxCatalogue | null;
  readonly shape: StageShape | null;
}): ReactNode {
  const { catalogue, shape } = props;
  return (
    <div data-testid="sandboxes-defaults-summary">
      <DefaultsCard action={null}>
        <DefaultsRow label={SIZE_LABEL} controlId={null}>
          <div
            className="text-ui-sm wrap-anywhere"
            data-testid="sandboxes-defaults-size"
          >
            {catalogue === null || shape === null ? (
              <p>{catalogue === null ? "…" : SANDBOXES_CANT_BE_CREATED}</p>
            ) : (
              <>
                <p>{sizeLabel(shape)}</p>
                <p className="text-ui-xs text-muted-foreground">
                  {sizeDetail(catalogue, shape)}
                </p>
              </>
            )}
          </div>
        </DefaultsRow>
        <DefaultsRow label={SANDBOX_PERIOD_LABEL.idle} controlId={null}>
          <p className="text-ui-sm" data-testid="sandboxes-defaults-idle">
            {shape === null ? "…" : sandboxPeriodLabel(shape.idleMinutes)}
          </p>
        </DefaultsRow>
        <DefaultsRow label={SANDBOX_PERIOD_LABEL.resting} controlId={null}>
          <p className="text-ui-sm" data-testid="sandboxes-defaults-resting">
            {shape === null
              ? "…"
              : restingValue(shape.destroyAfterRestingMinutes)}
          </p>
        </DefaultsRow>
      </DefaultsCard>
    </div>
  );
}

function restingValue(minutes: number | null): string {
  return minutes === null ? "never" : sandboxPeriodLabel(minutes);
}

function SandboxDefaultsForm(props: {
  readonly catalogue: SandboxCatalogue;
  readonly initialShape: StageShape;
  readonly saving: boolean;
  readonly onSave: (defaults: SandboxConfigurationDefaults) => void;
}): ReactNode {
  const ids = useId();
  const { catalogue, initialShape } = props;
  const options = configurationShapeOptions(catalogue);
  const initialKey = sizeKey(catalogue, initialShape);
  const [size, setSize] = useState(initialKey);
  const [idle, setIdle] = useState(() =>
    sandboxPeriodDraft(initialShape.idleMinutes),
  );
  const [resting, setResting] = useState(() =>
    sandboxPeriodDraft(initialShape.destroyAfterRestingMinutes),
  );
  const picked =
    options.find((option) => sizeKey(catalogue, option) === size) ?? null;
  const idleMinutes = sandboxPeriodMinutes(idle);
  const restingMinutes = sandboxPeriodMinutes(resting);
  const changed =
    size !== initialKey ||
    idleMinutes !== initialShape.idleMinutes ||
    restingMinutes !== initialShape.destroyAfterRestingMinutes;
  const periodsRefused =
    idleMinutes === null ||
    sandboxPeriodRefusal("idle", idle) !== null ||
    sandboxPeriodRefusal("resting", resting) !== null;
  const defaults =
    picked === null || periodsRefused
      ? null
      : stageShapeDefaults(catalogue, {
          ...picked,
          idleMinutes,
          destroyAfterRestingMinutes: restingMinutes,
        });
  const sizeRefusal =
    changed && !periodsRefused && defaults === null ? "Pick a size." : null;
  return (
    <form
      noValidate
      data-testid="sandboxes-defaults-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!props.saving && defaults !== null) props.onSave(defaults);
      }}
    >
      <DefaultsCard
        action={
          <Button
            type="submit"
            disabled={!changed || defaults === null || props.saving}
            data-testid="sandboxes-defaults-save"
          >
            Save defaults
            {props.saving ? (
              <AgentSpinningDots
                className={undefined}
                testId="sandboxes-defaults-saving"
                variant={undefined}
                tone="muted"
              />
            ) : null}
          </Button>
        }
      >
        <SizeRow
          disabled={props.saving}
          id={`${ids}-size`}
          catalogue={catalogue}
          options={options}
          picked={picked}
          value={size}
          refusal={sizeRefusal}
          onChange={setSize}
        />
        <PeriodRow
          disabled={props.saving}
          id={`${ids}-idle`}
          kind="idle"
          draft={idle}
          testId="sandboxes-defaults-idle-input"
          onChange={setIdle}
        />
        <PeriodRow
          disabled={props.saving}
          id={`${ids}-resting`}
          kind="resting"
          draft={resting}
          testId="sandboxes-defaults-resting-input"
          onChange={setResting}
        />
      </DefaultsCard>
    </form>
  );
}

function SizeRow(props: {
  readonly disabled: boolean;
  readonly id: string;
  readonly catalogue: SandboxCatalogue;
  readonly options: readonly StageSize[];
  /** The option `value` names, or `null` when it is no longer offered. */
  readonly picked: StageSize | null;
  readonly value: string;
  readonly refusal: string | null;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const { id, catalogue, options, picked, refusal } = props;
  const refusalId = `${id}-refusal`;
  return (
    <DefaultsRow label={SIZE_LABEL} controlId={id}>
      <Select
        disabled={props.disabled}
        value={props.value}
        onValueChange={props.onChange}
      >
        <SelectTrigger
          id={id}
          className="w-full"
          aria-invalid={refusal !== null}
          aria-describedby={refusal === null ? undefined : refusalId}
        >
          <SelectValue>
            {picked === null ? null : sizeLabel(picked)}
          </SelectValue>
          {picked === null ? null : (
            <span className="ml-auto text-muted-foreground tabular-nums">
              {stagePriceLabel(catalogue, picked)}
            </span>
          )}
        </SelectTrigger>
        <SelectContent align="end">
          {SIZE_GROUPS.map((os) => (
            <SizeOptionGroup
              key={os}
              label={sandboxOsLabel(os)}
              catalogue={catalogue}
              options={options.filter((option) => option.os === os)}
            />
          ))}
        </SelectContent>
      </Select>
      {refusal === null ? null : (
        <p id={refusalId} role="alert" className="text-ui-xs text-destructive">
          {refusal}
        </p>
      )}
    </DefaultsRow>
  );
}

function SizeOptionGroup(props: {
  readonly label: string;
  readonly catalogue: SandboxCatalogue;
  readonly options: readonly StageSize[];
}): ReactNode {
  const { catalogue, options } = props;
  if (options.length === 0) return null;
  return (
    <SelectGroup>
      <SelectLabel>{props.label}</SelectLabel>
      {options.map((option) => (
        <SandboxSizeOption
          key={sizeKey(catalogue, option)}
          value={sizeKey(catalogue, option)}
          catalogue={catalogue}
          size={option}
        />
      ))}
    </SelectGroup>
  );
}

function PeriodRow(props: {
  readonly disabled: boolean;
  readonly id: string;
  readonly kind: SandboxPeriodKind;
  readonly draft: SandboxPeriodDraft;
  readonly testId: string;
  readonly onChange: (draft: SandboxPeriodDraft) => void;
}): ReactNode {
  return (
    <DefaultsRow label={SANDBOX_PERIOD_LABEL[props.kind]} controlId={props.id}>
      <SandboxPeriodInput {...props} />
    </DefaultsRow>
  );
}
