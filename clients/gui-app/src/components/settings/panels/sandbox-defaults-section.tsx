import { useId, useState, type ReactNode } from "react";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { mayChangeConfiguration } from "@/components/settings/environment/configuration-source";
import { configurationWriteIssue } from "@/components/settings/environment/configuration-write-issue";
import { ConfigurationWriteFeedback } from "@/components/settings/environment/configuration-write-feedback";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import {
  canChangeNames,
  canChangeSentence,
} from "@/hooks/environment/team/can-change-names";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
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
  sandboxIdleRefusal,
  sandboxPeriodDraft,
  sandboxPeriodLabel,
  sandboxPeriodMinutes,
  sandboxRestingRefusal,
  type SandboxPageConfiguration,
  type SandboxPeriodUnit,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  configurationShapeOptions,
  configurationStageShape,
  stageGrowth,
  stagePrice,
  stageProviderFor,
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
  shortAwakePriceLabel,
  wakeString,
} from "@/lib/sandboxes/sandbox-strings";

const SIZE_LABEL = "Size";
const IDLE_LABEL = "Suspend when idle for";
const RESTING_LABEL = "Destroy when asleep for";

type DefaultsPeriodUnit = SandboxPeriodUnit | "never";

const IDLE_UNITS: readonly DefaultsPeriodUnit[] = ["minutes", "hours", "days"];
const RESTING_UNITS: readonly DefaultsPeriodUnit[] = [...IDLE_UNITS, "never"];

const SIZE_GROUPS = ["linux", "windows"] as const;

/** The key a configuration's environment is listed under: `personal` or the team id. */
function configurationEnvironmentKey(
  configuration: SandboxPageConfiguration,
): string {
  return configuration.kind === "team" ? configuration.teamId : "personal";
}

function sizePrice(
  catalogue: SandboxCatalogue,
  shape: StageSize,
): string | null {
  const price = stagePrice(catalogue, shape);
  if (price === null) return null;
  const label = shortAwakePriceLabel(price.awakeMcPerHour, price.offer);
  return price.exact ? label : `from ${label}`;
}

/** `Linux · 2 vCPU · 4 GB`. */
function sizeLabel(size: StageSize): string {
  return `${sandboxOsLabel(size.os)} · ${sandboxShapeLabel(size.cpus, size.memoryMb)}`;
}

/**
 * What a size's label leaves out: what it grows to, its hourly rate (`from`
 * unless the catalogue prices that shape exactly) and how waking it behaves.
 */
function sizeDetail(catalogue: SandboxCatalogue, size: StageSize): string {
  const provider = stageProviderFor(catalogue, size.os);
  const growth = sandboxGrowthLabel(
    size.cpus,
    size.memoryMb,
    stageGrowth(catalogue, size),
  );
  return [
    growth === null ? null : sentenceCase(growth),
    sizePrice(catalogue, size),
    provider === null ? null : wakeString(provider.suspendFidelity),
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
  // Held here, not in the form: a conflict rereads the item, and the form
  // mounted on its new revision still shows why the save did not land.
  const { put } = useConfigurationItemMutations();
  const issue =
    put.data === undefined ? null : configurationWriteIssue(put.data);
  return (
    <section
      aria-label="Defaults for new sandboxes"
      className="mb-6 flex flex-col gap-3"
      data-testid="sandboxes-defaults"
    >
      <h2 className="text-ui font-medium">Defaults</h2>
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
          key={`${body.revision ?? "none"}`}
          catalogue={body.catalogue}
          initialShape={body.shape}
          saving={put.isPending}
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

function refusalId(controlId: string): string {
  return `${controlId}-refusal`;
}

/** One setting: its label left, its value or control right, stacked on a phone. */
function DefaultsRow(props: {
  readonly label: string;
  /** The control the label names, or `null` where the value is only read. */
  readonly controlId: string | null;
  readonly refusal: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const { controlId } = props;
  return (
    <div className="grid grid-cols-1 items-start gap-x-6 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
      {controlId === null ? (
        <span className="text-ui-sm font-medium">{props.label}</span>
      ) : (
        <Label htmlFor={controlId} className="sm:min-h-8">
          {props.label}
        </Label>
      )}
      <div className="flex min-w-0 flex-col gap-1.5">
        {props.children}
        {controlId === null || props.refusal === null ? null : (
          <p
            id={refusalId(controlId)}
            role="alert"
            className="text-ui-xs text-destructive"
          >
            {props.refusal}
          </p>
        )}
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
        <DefaultsRow label={SIZE_LABEL} controlId={null} refusal={null}>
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
        <DefaultsRow label={IDLE_LABEL} controlId={null} refusal={null}>
          <p className="text-ui-sm" data-testid="sandboxes-defaults-idle">
            {shape === null ? "…" : sandboxPeriodLabel(shape.idleMinutes)}
          </p>
        </DefaultsRow>
        <DefaultsRow label={RESTING_LABEL} controlId={null} refusal={null}>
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

/** A period as typed. `never` keeps the number, for a unit picked after it. */
interface DefaultsPeriod {
  readonly value: string;
  readonly unit: DefaultsPeriodUnit;
}

/** The period in minutes; `null` for never, and for an empty number. */
function defaultsPeriodMinutes(period: DefaultsPeriod): number | null {
  return period.unit === "never"
    ? null
    : sandboxPeriodMinutes({ value: period.value, unit: period.unit });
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
  const [idle, setIdle] = useState<DefaultsPeriod>(() =>
    sandboxPeriodDraft(initialShape.idleMinutes),
  );
  const [resting, setResting] = useState<DefaultsPeriod>(() =>
    initialShape.destroyAfterRestingMinutes === null
      ? { value: "", unit: "never" }
      : sandboxPeriodDraft(initialShape.destroyAfterRestingMinutes),
  );
  const picked =
    options.find((option) => sizeKey(catalogue, option) === size) ?? null;
  const idleMinutes = defaultsPeriodMinutes(idle);
  const restingMinutes = defaultsPeriodMinutes(resting);
  const idleRefusal = sandboxIdleRefusal(idleMinutes);
  const restingRefusal = sandboxRestingRefusal(restingMinutes);
  const changed =
    size !== initialKey ||
    idleMinutes !== initialShape.idleMinutes ||
    restingMinutes !== initialShape.destroyAfterRestingMinutes;
  const periodsRefused =
    idleMinutes === null || idleRefusal !== null || restingRefusal !== null;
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
        if (defaults !== null) props.onSave(defaults);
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
          id={`${ids}-size`}
          catalogue={catalogue}
          options={options}
          picked={picked}
          value={size}
          refusal={sizeRefusal}
          onChange={setSize}
        />
        <PeriodRow
          id={`${ids}-idle`}
          label={IDLE_LABEL}
          units={IDLE_UNITS}
          period={idle}
          refusal={idleRefusal}
          testId="sandboxes-defaults-idle-input"
          onChange={setIdle}
        />
        <PeriodRow
          id={`${ids}-resting`}
          label={RESTING_LABEL}
          units={RESTING_UNITS}
          period={resting}
          refusal={restingRefusal}
          testId="sandboxes-defaults-resting-input"
          onChange={setResting}
        />
      </DefaultsCard>
    </form>
  );
}

function SizeRow(props: {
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
  return (
    <DefaultsRow label={SIZE_LABEL} controlId={id} refusal={refusal}>
      <Select value={props.value} onValueChange={props.onChange}>
        <SelectTrigger
          id={id}
          className="w-full"
          aria-invalid={refusal !== null}
          aria-describedby={refusal === null ? undefined : refusalId(id)}
        >
          <SelectValue>
            {picked === null ? null : sizeLabel(picked)}
          </SelectValue>
          {picked === null ? null : (
            <span className="ml-auto text-muted-foreground tabular-nums">
              {sizePrice(catalogue, picked)}
            </span>
          )}
        </SelectTrigger>
        <SelectContent align="end" className="max-w-[min(90vw,26rem)]">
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
        <SelectItem
          key={sizeKey(catalogue, option)}
          value={sizeKey(catalogue, option)}
        >
          <span className="flex min-w-0 flex-col gap-0.5 py-1">
            <span className="font-medium">
              {sandboxShapeLabel(option.cpus, option.memoryMb)}
            </span>
            <span className="text-ui-xs text-muted-foreground">
              {sizeDetail(catalogue, option)}
            </span>
          </span>
        </SelectItem>
      ))}
    </SelectGroup>
  );
}

function PeriodRow(props: {
  readonly id: string;
  readonly label: string;
  /** The units offered; `never` only where the period may be never. */
  readonly units: readonly DefaultsPeriodUnit[];
  readonly period: DefaultsPeriod;
  readonly refusal: string | null;
  readonly testId: string;
  readonly onChange: (period: DefaultsPeriod) => void;
}): ReactNode {
  const { id, label, units, period, refusal } = props;
  const never = period.unit === "never";
  return (
    <DefaultsRow label={label} controlId={id} refusal={refusal}>
      <div className="flex min-w-0 gap-2">
        <Input
          id={id}
          inputMode="numeric"
          value={never ? "" : period.value}
          // An empty period is never too, where never is offered.
          placeholder={!never && units.includes("never") ? "Never" : undefined}
          disabled={never}
          aria-invalid={refusal !== null}
          aria-describedby={refusal === null ? undefined : refusalId(id)}
          data-testid={props.testId}
          onChange={(event) =>
            props.onChange({ ...period, value: event.target.value })
          }
        />
        <Select
          value={period.unit}
          onValueChange={(value) => {
            const unit = units.find((candidate) => candidate === value);
            if (unit !== undefined) props.onChange({ ...period, unit });
          }}
        >
          <SelectTrigger className="w-28 shrink-0" aria-label={`${label} unit`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {units.map((unit) => (
              <SelectItem key={unit} value={unit}>
                {unit}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </DefaultsRow>
  );
}
