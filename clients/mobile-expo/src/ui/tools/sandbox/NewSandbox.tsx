import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Linking, StyleSheet, TextInput } from "react-native";
import {
  sandboxReadinessContext,
  sandboxReadinessLine,
} from "@/lib/sandboxes/sandbox-readiness";
import {
  sandboxAddCreditsUrl,
  type SandboxPeriodDraft,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  consequenceClauses,
  defaultShapeRung,
  rememberedOrConfigurationStageShape,
  stageBalanceMc,
  stageConfigurationCopy,
  stageConfigurationKey,
  stageConfigurations,
  stageCreditShortfallMc,
  stageNeedsCredits,
  stagePrice,
  stagePriceLabel,
  type SandboxConfigurationDefaults,
  type StageConfiguration,
  type StagePrice,
  type StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  awakePriceDollars,
  configurationLabel,
  DISK_SET_BY_SIZE,
  NO_DESKTOP_ON_WINDOWS,
  paidFromLabel,
  restingRateDollars,
  sandboxGrowthLabel,
  sandboxOsLabel,
  sandboxShapeLabel,
  SANDBOXES_CANT_BE_CREATED,
  sentenceCase,
  SHAPE_SHEET_NOTE,
  USE_THESE_SETTINGS,
  wakeString,
} from "@/lib/sandboxes/sandbox-strings";
import {
  rememberedSandboxShape,
  useSandboxShapeMemoryStore,
} from "@/stores/composer/sandbox-shape-memory-store";
import { stagedSandboxName } from "@traycer-clients/shared/sandboxes/staged-sandbox-name";
import type { ComputerClient } from "../../../client";
import { environment } from "../../auth/environment";
import { useAppearance } from "../../appearance";
import {
  Choice,
  Group,
  MainButton,
  Note,
  Page,
  Pending,
  Row,
  Segments,
} from "../../settings/controls";
import { useCell } from "../../settings/machine/cell";
import { ReadFailed, Refusal } from "../../settings/machine/sandboxes/parts";
import { PeriodFields } from "../../settings/machine/sandboxes/period";
import { sandboxServiceOf } from "../../settings/machine/sandboxes/service";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { sandboxCalls } from "./calls";
import {
  formOf,
  MB_PER_GIB,
  offeredSystems,
  providerOf,
  readForm,
  rungFields,
  rungKey,
  rungOf,
  sizeOptions,
  withNamedDisk,
  type ShapeForm,
  type SizeProblems,
} from "./shape-form";
import type { SandboxChoice } from "./start";

const NAME_MAX_LENGTH = 191;
const PERSONAL: StageConfiguration = { kind: "personal" };

/** Chooses the sandbox a send creates. It creates nothing itself. */
export function NewSandbox({
  computer,
  chosen,
  onChoose,
}: {
  computer: ComputerClient;
  chosen: SandboxChoice | null;
  onChoose: (choice: SandboxChoice) => void;
}) {
  useBar({ title: "New sandbox" });
  const navigator = useNavigator();
  const service = sandboxServiceOf(computer);
  const catalogue = useCell(service.catalogue);
  const user = useCell(service.user);
  const environments = useCell(service.fleet.environments);
  const hostId = computer.remote?.hostId ?? null;
  const memory = useSandboxShapeMemoryStore();
  const configurations = useMemo(
    () => stageConfigurations(user.data),
    [user.data],
  );
  const [key, setKey] = useState(
    chosen === null
      ? (hostId !== null && memory.lastConfigurationByHost[hostId]) ||
          "personal"
      : stageConfigurationKey(chosen.configuration),
  );
  const configuration =
    configurations.find((item) => stageConfigurationKey(item) === key) ??
    PERSONAL;
  const configurationKey = stageConfigurationKey(configuration);
  const environmentId =
    environments.data?.find((row) =>
      configuration.kind === "personal"
        ? row.kind === "personal"
        : row.kind === "team" && row.ownerId === configuration.teamId,
    )?.environmentId ?? null;
  const defaults = useCell(
    environmentId === null ? null : service.defaults.of(environmentId),
  );
  // A default that cannot be read falls back to the built-in one.
  const settled =
    defaults.data !== null ||
    defaults.failed ||
    (environmentId === null &&
      (environments.data !== null || environments.failed));

  if (catalogue.data === null)
    return (
      <Page>
        {catalogue.failed ? (
          <ReadFailed
            label="Couldn't load sizes and regions"
            error={catalogue.error}
            busy={catalogue.loading}
            onRetry={() => void catalogue.refresh()}
          />
        ) : (
          <Pending label="sizes and regions" reading={catalogue} />
        )}
      </Page>
    );
  if (!settled)
    return (
      <Page>
        <Pending label="sizes and regions" reading={defaults} />
      </Page>
    );
  const chosenHere =
    chosen !== null &&
    stageConfigurationKey(chosen.configuration) === configurationKey
      ? chosen
      : null;
  return (
    <Page>
      {configurations.length > 1 && (
        <Group
          footer={`Paid from ${paidFromLabel(stageConfigurationCopy(configuration)).toLowerCase()}.`}
        >
          <Choice
            label="Belongs to"
            options={configurations.map(stageConfigurationKey)}
            value={configurationKey}
            display={(option) =>
              configurationLabel(
                stageConfigurationCopy(
                  configurations.find(
                    (item) => stageConfigurationKey(item) === option,
                  ) ?? PERSONAL,
                ),
              )
            }
            onChange={setKey}
          />
        </Group>
      )}
      <Shape
        key={configurationKey}
        computer={computer}
        catalogue={catalogue.data}
        configuration={configuration}
        environmentId={environmentId}
        defaults={defaults.data?.defaults ?? null}
        initialShape={
          chosenHere?.shape ??
          rememberedSandboxShape(memory.byHost, hostId, configurationKey)
        }
        initialName={chosenHere?.name ?? ""}
        onUse={(choice) => {
          memory.remember(hostId, configurationKey, choice.shape);
          memory.rememberConfiguration(hostId, configurationKey);
          onChoose(choice);
          navigator.back();
        }}
      />
    </Page>
  );
}

function Shape({
  computer,
  catalogue,
  configuration,
  environmentId,
  defaults,
  initialShape,
  initialName,
  onUse,
}: {
  computer: ComputerClient;
  catalogue: SandboxCatalogue;
  configuration: StageConfiguration;
  environmentId: string | null;
  defaults: SandboxConfigurationDefaults | null;
  initialShape: StageShape | null;
  initialName: string;
  onUse: (choice: SandboxChoice) => void;
}) {
  const [opening] = useState(() =>
    rememberedOrConfigurationStageShape(catalogue, initialShape, defaults),
  );
  if (opening === null) return <Note>{SANDBOXES_CANT_BE_CREATED}</Note>;
  return (
    <ShapeFields
      computer={computer}
      catalogue={catalogue}
      configuration={configuration}
      environmentId={environmentId}
      opening={opening}
      initialName={initialName}
      onUse={onUse}
    />
  );
}

function ShapeFields({
  computer,
  catalogue,
  configuration,
  environmentId,
  opening,
  initialName,
  onUse,
}: {
  computer: ComputerClient;
  catalogue: SandboxCatalogue;
  configuration: StageConfiguration;
  environmentId: string | null;
  opening: StageShape;
  initialName: string;
  onUse: (choice: SandboxChoice) => void;
}) {
  const service = sandboxServiceOf(computer);
  const user = useCell(service.user);
  const team = useCell(
    configuration.kind === "team"
      ? service.balances.of(configuration.teamName)
      : null,
  );
  const [form, setForm] = useState<ShapeForm>(() =>
    formOf(
      opening,
      stagedSandboxName(initialName),
      providerOf(catalogue, opening, opening.os) ?? catalogue.providers[0],
    ),
  );
  // A half-typed number is priced and checked only once the edit ends.
  const [settled, setSettled] = useState(true);
  const provider = providerOf(catalogue, opening, form.os);
  const read = provider === null ? null : readForm(form, provider);
  const shape = read?.shape ?? null;
  const named =
    shape === null || provider === null ? null : withNamedDisk(shape, provider);
  // The price stays on the last shape on offer while a value is refused.
  const [offered, setOffered] = useState(named ?? opening);
  if (named !== null && !sameShape(named, offered)) setOffered(named);
  const ready = useReadiness(
    computer,
    configuration,
    environmentId,
    settled ? shape : null,
  );
  if (provider === null || read === null)
    return <Note>That operating system isn’t offered yet.</Note>;

  const edit = (fields: Partial<ShapeForm>) =>
    setForm((current) => ({ ...current, ...fields }));
  const editSize = (fields: Partial<ShapeForm>) => {
    setSettled(false);
    edit(fields);
  };
  const settle = () => setSettled(true);
  const { problems } = read;
  const wake = wakeString(provider.suspendFidelity);
  const price = stagePrice(catalogue, shape ?? offered);
  const balance = stageBalanceMc(
    user.data,
    configuration,
    () => team.data?.balanceMc ?? null,
  );
  const needsCredits = stageNeedsCredits(balance, price);
  const clauses = consequenceClauses({
    configuration,
    price,
    needsCredits,
    billingStarted: false,
    shortfallMc: stageCreditShortfallMc(balance, price),
    audience: "private",
    reachHost: null,
    unmovedComputer: null,
  });
  const access = clauses.find(({ kind }) => kind === "team")?.text ?? null;
  const cost = clauses.find(({ kind }) => kind === "price")?.text ?? null;
  const systems = offeredSystems(catalogue);

  return (
    <>
      {access !== null && <Note>{access}</Note>}
      <Group footer={form.os === "windows" ? NO_DESKTOP_ON_WINDOWS : null}>
        <LabelledInput
          label="Name"
          value={form.name}
          maxLength={NAME_MAX_LENGTH}
          onChange={(name) => edit({ name })}
        />
        {systems.length === 1 ? (
          <Row label="System" value={sandboxOsLabel(form.os)} />
        ) : (
          <Row label="System">
            <Segments
              label="System"
              options={systems}
              value={form.os}
              display={sandboxOsLabel}
              onChange={(os) => {
                const next = providerOf(catalogue, opening, os);
                if (next === null) return;
                const rung = defaultShapeRung(next);
                settle();
                edit({
                  os,
                  region: next.regions[0].id,
                  growingDiskGb: "",
                  ...(rung === null
                    ? { diskGb: String(next.shape.diskDefaultMb / MB_PER_GIB) }
                    : rungFields(rung)),
                });
              }}
            />
          </Row>
        )}
        <Choice
          label="Region"
          options={provider.regions.map((region) => region.id)}
          value={form.region}
          display={(id) =>
            provider.regions.find((region) => region.id === id)?.label ?? id
          }
          onChange={(region) => {
            settle();
            edit({ region });
          }}
        />
      </Group>
      {provider.shapes === null ? (
        <FreeSize
          form={form}
          problems={problems}
          ready={ready}
          onEdit={editSize}
          onSettle={settle}
        />
      ) : (
        <ListedSize
          catalogue={catalogue}
          provider={provider}
          shapes={provider.shapes}
          form={form}
          settled={settled}
          problems={problems}
          ready={ready}
          onPick={(fields) => {
            settle();
            edit(fields);
          }}
          onEdit={editSize}
          onSettle={settle}
        />
      )}
      <PeriodFields
        kind="idle"
        draft={form.idle}
        note={wake}
        disabled={false}
        onChange={(idle: SandboxPeriodDraft) => edit({ idle })}
      />
      <PeriodFields
        kind="resting"
        draft={form.resting}
        note={null}
        disabled={false}
        onChange={(resting: SandboxPeriodDraft) => edit({ resting })}
      />
      <Costs
        price={price}
        note={needsCredits || price === null ? cost : null}
        warns={needsCredits}
        onAddCredits={
          needsCredits
            ? () =>
                void Linking.openURL(
                  sandboxAddCreditsUrl(
                    environment.signInUrl,
                    configuration.kind === "personal"
                      ? configuration
                      : {
                          ...configuration,
                          environmentId: environmentId ?? "",
                        },
                  ),
                )
            : null
        }
      />
      <Note>{SHAPE_SHEET_NOTE}</Note>
      <MainButton
        label={USE_THESE_SETTINGS}
        busy={false}
        disabled={shape === null}
        onPress={() => {
          if (shape === null) return;
          onUse({
            kind: "new",
            configuration,
            shape,
            name: stagedSandboxName(form.name),
            wakeString: wake,
          });
        }}
      />
    </>
  );
}

function sameShape(left: StageShape, right: StageShape): boolean {
  return (
    left.os === right.os &&
    left.region === right.region &&
    left.cpus === right.cpus &&
    left.memoryMb === right.memoryMb &&
    left.diskMb === right.diskMb &&
    left.idleMinutes === right.idleMinutes &&
    left.destroyAfterRestingMinutes === right.destroyAfterRestingMinutes
  );
}

/** How soon this size starts, as the server says it now. */
function useReadiness(
  computer: ComputerClient,
  configuration: StageConfiguration,
  environmentId: string | null,
  shape: StageShape | null,
): string | null {
  const [answer, setAnswer] = useState<{
    readonly shape: StageShape;
    readonly line: string | null;
  } | null>(null);
  const known = configuration.kind === "personal" || environmentId !== null;
  const size = shape === null ? null : JSON.stringify(shape);
  useEffect(() => {
    if (size === null || !known || computer.accountReads === undefined) return;
    const asked: StageShape = JSON.parse(size);
    let open = true;
    const timer = setTimeout(() => {
      void sandboxCalls(computer)
        .catalogue(
          sandboxReadinessContext(
            configuration.kind === "personal" ? null : environmentId,
            asked,
          ),
        )
        .then(
          (result) => {
            if (open && result.kind === "ok")
              setAnswer({
                shape: asked,
                line: sandboxReadinessLine(result.catalogue, asked),
              });
          },
          () => undefined,
        );
    }, 300);
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [computer, configuration.kind, environmentId, known, size]);
  return shape !== null && answer !== null && sameShape(answer.shape, shape)
    ? answer.line
    : null;
}

type SizeRows = {
  form: ShapeForm;
  problems: SizeProblems;
  ready: string | null;
  onEdit: (fields: Partial<ShapeForm>) => void;
  onSettle: () => void;
};

function ListedSize({
  catalogue,
  provider,
  shapes,
  form,
  settled,
  problems,
  ready,
  onPick,
  onEdit,
  onSettle,
}: SizeRows & {
  catalogue: SandboxCatalogue;
  provider: SandboxCatalogue["providers"][number];
  shapes: NonNullable<SandboxCatalogue["providers"][number]["shapes"]>;
  settled: boolean;
  onPick: (fields: Partial<ShapeForm>) => void;
}) {
  const selected = rungOf(form, shapes);
  const grows = selected?.grows !== undefined;
  const options = sizeOptions(
    provider,
    shapes,
    selected,
    grows ? form.diskGb : form.growingDiskGb,
  );
  // A partial disk can name a fixed size before the edit ends.
  const locked = !grows && settled;
  const growth =
    selected === null
      ? null
      : sandboxGrowthLabel(
          selected.cpus,
          selected.memoryMb,
          selected.grows ?? null,
        );
  const keys = options.map(({ rung }) => rungKey(rung));
  return (
    <>
      <Group
        title="Size"
        footer={
          <Lines
            refusal={problems.size}
            lines={[growth === null ? null : sentenceCase(growth), ready]}
          />
        }
      >
        <Choice
          label="Size"
          options={selected === null ? ["", ...keys] : keys}
          value={selected === null ? "" : rungKey(selected)}
          display={(key) => {
            const option = options.find(({ rung }) => rungKey(rung) === key);
            if (option === undefined) return "Pick a size";
            const { rung, diskGb } = option;
            const label = sandboxShapeLabel(rung.cpus, rung.memoryMb);
            const cost = stagePriceLabel(catalogue, {
              os: form.os,
              region: form.region,
              cpus: rung.cpus,
              memoryMb: rung.memoryMb,
              diskMb: Number(diskGb) * MB_PER_GIB,
            });
            return cost === null ? label : `${label} · ${cost}`;
          }}
          onChange={(key) => {
            const option = options.find(({ rung }) => rungKey(rung) === key);
            if (option === undefined) return;
            const { rung, diskGb } = option;
            onPick({
              ...rungFields(rung),
              diskGb,
              ...(rung.grows === undefined && grows
                ? { growingDiskGb: form.diskGb }
                : {}),
            });
          }}
        />
      </Group>
      <Group
        footer={
          <Lines
            refusal={problems.disk}
            lines={[locked ? DISK_SET_BY_SIZE : null]}
          />
        }
      >
        <LabelledInput
          label="Disk"
          unit="GB"
          numeric
          disabled={locked}
          value={form.diskGb}
          onChange={(diskGb) => onEdit({ diskGb })}
          onDone={onSettle}
        />
      </Group>
    </>
  );
}

/** The numbers of a provider that lists no sizes. */
function FreeSize({ form, problems, ready, onEdit, onSettle }: SizeRows) {
  return (
    <Group
      title="Size"
      footer={
        <Lines
          refusal={problems.cpus ?? problems.memory ?? problems.disk}
          lines={[ready]}
        />
      }
    >
      <LabelledInput
        label="vCPU"
        numeric
        value={form.cpus}
        onChange={(cpus) => onEdit({ cpus })}
        onDone={onSettle}
      />
      <LabelledInput
        label="Memory"
        unit="GB"
        numeric
        value={form.memoryGb}
        onChange={(memoryGb) => onEdit({ memoryGb })}
        onDone={onSettle}
      />
      <LabelledInput
        label="Disk"
        unit="GB"
        numeric
        value={form.diskGb}
        onChange={(diskGb) => onEdit({ diskGb })}
        onDone={onSettle}
      />
    </Group>
  );
}

function Costs({
  price,
  note,
  warns,
  onAddCredits,
}: {
  price: StagePrice | null;
  note: string | null;
  warns: boolean;
  onAddCredits: (() => void) | null;
}) {
  const hourly = (dollars: string) =>
    `${price?.exact === false ? "from " : ""}${dollars}/h`;
  const suspended =
    price === null ? "—" : hourly(restingRateDollars(price.suspendedMcPerHour));
  const stopped =
    price === null ? "—" : hourly(restingRateDollars(price.stoppedMcPerHour));
  return (
    <Group
      title="Costs"
      footer={note !== null && warns ? <Refusal>{note}</Refusal> : note}
    >
      <Row
        label="While awake"
        value={
          price === null
            ? "—"
            : hourly(awakePriceDollars(price.awakeMcPerHour, price.offer))
        }
      />
      {suspended === stopped ? (
        <Row label="While suspended or stopped" value={suspended} />
      ) : (
        <>
          <Row label="While suspended" value={suspended} />
          <Row label="While stopped" value={stopped} />
        </>
      )}
      {onAddCredits !== null && (
        <Row
          label="Add credits"
          symbol="creditcard"
          chevron={false}
          onPress={onAddCredits}
        />
      )}
    </Group>
  );
}

function Lines({
  refusal,
  lines,
}: {
  refusal: string | null;
  lines: readonly (string | null)[];
}): ReactNode {
  if (refusal !== null) return <Refusal>{refusal}</Refusal>;
  const shown = lines.filter((line) => line !== null);
  return shown.length === 0 ? null : <Note>{shown.join("\n")}</Note>;
}

function LabelledInput({
  label,
  value,
  unit,
  numeric,
  disabled,
  maxLength,
  onChange,
  onDone,
}: {
  label: string;
  value: string;
  unit?: string;
  numeric?: boolean;
  disabled?: boolean;
  maxLength?: number;
  onChange: (value: string) => void;
  onDone?: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Row label={label} disabled={disabled}>
      <TextInput
        accessibilityLabel={unit === undefined ? label : `${label} in ${unit}`}
        value={value}
        editable={disabled !== true}
        maxLength={maxLength}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={numeric === true ? "decimal-pad" : "default"}
        returnKeyType="done"
        selectTextOnFocus={numeric}
        onChangeText={onChange}
        onBlur={onDone}
        style={[styles.input, { color: colors.muted }]}
      />
      {unit !== undefined && <Note>{unit}</Note>}
    </Row>
  );
}

const styles = StyleSheet.create({
  input: {
    flexShrink: 1,
    minWidth: 60,
    maxWidth: 220,
    paddingVertical: 0,
    fontSize: 17,
    textAlign: "right",
  },
});
