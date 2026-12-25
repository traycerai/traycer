import { notificationAsync, NotificationFeedbackType } from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Linking, View } from "react-native";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  sandboxReadinessContext,
  sandboxReadinessLine,
} from "@/lib/sandboxes/sandbox-readiness";
import {
  sandboxAddCreditsUrl,
  sandboxFrozenOffersAddCredits,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  consequenceClauses,
  rememberedOrConfigurationStageShape,
  stageBalanceMc,
  stageConfigurationCopy,
  stageConfigurationKey,
  stageCreditShortfallMc,
  stageNeedsCredits,
  stagePrice,
  stagePriceLabel,
  type StagePrice,
  type StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  DISK_SET_BY_SIZE,
  NO_DESKTOP_ON_WINDOWS,
  SANDBOXES_CANT_BE_CREATED,
  awakePriceDollars,
  formatSandboxDollars,
  newSandboxRowLabel,
  paidFromLabel,
  restingRateDollars,
  sandboxOsLabel,
  sandboxShapeLabel,
  wakeString,
} from "@/lib/sandboxes/sandbox-strings";
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import {
  rememberedSandboxShape,
  useSandboxShapeMemoryStore,
} from "@/stores/composer/sandbox-shape-memory-store";
import { createAnswerNeedsFreshKey } from "@traycer-clients/shared/host-client/sandbox-control";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import type {
  SandboxCatalogue,
  SandboxCatalogueProvider,
  SandboxShapeRung,
} from "@traycer/protocol/host/sandbox-control";
import { environment } from "../../../auth/environment";
import {
  Choice,
  Field,
  Group,
  MainButton,
  Note,
  Page,
  Pending,
  Row,
  useReading,
} from "../../controls";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { createFailure } from "./failure";
import { askSignIn } from "./menu";
import { environmentOf, useSandboxService, type Configurations } from "./model";
import { ReadFailed, Refusal } from "./parts";
import { PeriodFields } from "./period";
import {
  MB_PER_GIB,
  fieldsForSystem,
  formOf,
  growthLine,
  offeredSystems,
  providerForSystem,
  readForm,
  rungFields,
  rungKey,
  rungOfForm,
  selectableFormSizes,
  sizeDetail,
  withNamedDisk,
  type ShapeForm,
  type SizeProblems,
} from "./shape";

const NAME_MAX_LENGTH = 191;
const NO_PRICE = "—";

export const createTitle = (configuration: SandboxPageConfiguration) =>
  newSandboxRowLabel(stageConfigurationCopy(configuration));

/** Creates a sandbox in one environment, from the sizes on offer now. */
export function CreateSheet({
  configuration,
  configurations,
}: {
  configuration: SandboxPageConfiguration;
  configurations: Configurations;
}) {
  const service = useSandboxService();
  const { remote } = useSettings();
  const catalogue = useCell(service.catalogue);
  const environmentId =
    environmentOf(configurations, configuration)?.environmentId ?? null;
  const defaults = useCell(
    environmentId === null ? null : service.defaults.of(environmentId),
  );
  const [remembered] = useState(() =>
    rememberedSandboxShape(
      useSandboxShapeMemoryStore.getState().byHost,
      remote?.hostId ?? null,
      stageConfigurationKey(configuration),
    ),
  );
  const defaultsRead =
    environmentId === null || defaults.data !== null || defaults.failed;
  if (catalogue.data === null || !defaultsRead)
    return (
      <Page>
        {catalogue.failed ? (
          <ReadFailed
            label="Couldn't load sizes and regions."
            error={catalogue.error}
            busy={catalogue.loading}
            onRetry={() => void catalogue.refresh()}
          />
        ) : (
          <Pending label="sizes and regions" reading={catalogue} />
        )}
      </Page>
    );
  const opening = rememberedOrConfigurationStageShape(
    catalogue.data,
    remembered,
    defaults.data?.defaults ?? null,
  );
  return (
    <Page>
      {opening === null ? (
        <Note>{SANDBOXES_CANT_BE_CREATED}</Note>
      ) : (
        <CreateForm
          catalogue={catalogue.data}
          opening={opening}
          configuration={configuration}
          configurations={configurations}
        />
      )}
    </Page>
  );
}

function CreateForm({
  catalogue,
  opening,
  configuration,
  configurations,
}: {
  catalogue: SandboxCatalogue;
  opening: StageShape;
  configuration: SandboxPageConfiguration;
  configurations: Configurations;
}) {
  const service = useSandboxService();
  const { back, remote } = useSettings();
  const user = useCell(service.user);
  const bundle = useCell(
    configuration.kind === "team"
      ? service.balances.of(configuration.teamName)
      : null,
  );
  const [{ form, offered }, setState] = useState(() => {
    const provider =
      providerForSystem(catalogue, opening, opening.os) ??
      catalogue.providers[0];
    return {
      form: formOf(opening, provider),
      /** The last shape it had while no value was refused. */
      offered: withNamedDisk(opening, provider),
    };
  });
  const [committed, setCommitted] = useState(true);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const attempt = useRef<{ request: string; key: string } | null>(null);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const provider = providerForSystem(catalogue, opening, form.os);
  const shape = provider === null ? null : readForm(form, provider).shape;
  const readinessFor =
    committed && shape !== null && service.account !== null
      ? sandboxReadinessContext(
          configuration.kind === "team" ? configuration.environmentId : null,
          shape,
        )
      : null;
  const readiness = useReading(
    `sandbox-readiness:${JSON.stringify(readinessFor)}`,
    readinessFor === null ? null : () => service.readiness(readinessFor),
  );
  if (provider === null)
    return <Note>That operating system isn&apos;t offered yet.</Note>;

  const change = (
    fields: Partial<ShapeForm>,
    next: SandboxCatalogueProvider,
  ) => {
    setProblem(null);
    setState((current) => {
      const edited = { ...current.form, ...fields };
      const read = readForm(edited, next).shape;
      return {
        form: edited,
        offered: read === null ? current.offered : withNamedDisk(read, next),
      };
    });
  };
  const edit = (fields: Partial<ShapeForm>) => change(fields, provider);
  const editSize = (fields: Partial<ShapeForm>) => {
    setCommitted(false);
    edit(fields);
  };
  const commit = () => setCommitted(true);

  const { problems } = readForm(form, provider);
  const price = stagePrice(catalogue, shape ?? offered);
  const balance = stageBalanceMc(
    user.data,
    configuration,
    () => bundle.data?.balanceMc ?? null,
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
  const clause = (kind: (typeof clauses)[number]["kind"]) =>
    clauses.find((item) => item.kind === kind)?.text ?? null;
  const offersCredits = sandboxFrozenOffersAddCredits(
    configuration,
    configuration.kind === "team" &&
      configurations.billing.has(configuration.teamId),
  );
  const readinessLine =
    readiness.data === null || shape === null
      ? null
      : sandboxReadinessLine(readiness.data, shape);
  const team = clause("team");
  const systems = offeredSystems(catalogue);

  async function create() {
    if (shape === null || creating) return;
    if (service.account === null) {
      askSignIn();
      return;
    }
    const memory = useSandboxShapeMemoryStore.getState();
    const hostId = remote?.hostId ?? null;
    const configurationKey = stageConfigurationKey(configuration);
    memory.remember(hostId, configurationKey, shape);
    memory.rememberConfiguration(hostId, configurationKey);
    const request = {
      ...stagedSandboxCreateRequest(
        shape,
        stagedSandboxName(form.name),
        configuration.kind === "team" ? configuration.environmentId : null,
        null,
        "",
      ),
    };
    // The same request keeps its key until it is answered, so a second press
    // after a lost answer makes one sandbox.
    const signature = JSON.stringify(request);
    if (attempt.current?.request !== signature)
      attempt.current = {
        request: signature,
        key: globalThis.crypto.randomUUID(),
      };
    setCreating(true);
    setProblem(null);
    try {
      await service.create({
        ...request,
        clientRequestId: attempt.current.key,
      });
      void notificationAsync(NotificationFeedbackType.Success);
      if (open.current) back();
    } catch (error) {
      if (
        error instanceof SandboxOperationError &&
        createAnswerNeedsFreshKey(error.failure)
      )
        attempt.current = null;
      if (open.current)
        setProblem(createFailure(error, configuration, offersCredits));
    } finally {
      if (open.current) setCreating(false);
    }
  }

  return (
    <>
      {team !== null && <Note>{team}</Note>}
      <Group title="Name">
        <Field
          label="Name"
          value={form.name}
          disabled={creating}
          onChange={(name) => edit({ name: name.slice(0, NAME_MAX_LENGTH) })}
        />
      </Group>
      <Group footer={form.os === "windows" ? NO_DESKTOP_ON_WINDOWS : null}>
        {systems.length === 1 ? (
          <Row label="System" value={sandboxOsLabel(form.os)} />
        ) : (
          <Choice
            label="System"
            options={systems}
            value={form.os}
            display={sandboxOsLabel}
            disabled={creating}
            onChange={(os) => {
              const next = providerForSystem(catalogue, opening, os);
              if (next === null) return;
              commit();
              change(fieldsForSystem(os, next), next);
            }}
          />
        )}
        <Choice
          label="Region"
          options={provider.regions.map((region) => region.id)}
          value={form.region}
          display={(id) =>
            provider.regions.find((region) => region.id === id)?.label ?? id
          }
          disabled={creating}
          onChange={(region) => {
            commit();
            edit({ region });
          }}
        />
      </Group>
      {provider.shapes === null ? (
        <FreeSize
          form={form}
          problems={problems}
          readiness={readinessLine}
          disabled={creating}
          onEdit={editSize}
          onCommit={commit}
        />
      ) : (
        <ListedSizes
          catalogue={catalogue}
          provider={provider}
          shapes={provider.shapes}
          form={form}
          committed={committed}
          problems={problems}
          readiness={readinessLine}
          disabled={creating}
          onPick={(fields) => {
            commit();
            edit(fields);
          }}
          onEdit={editSize}
          onCommit={commit}
        />
      )}
      <PeriodFields
        kind="idle"
        draft={form.idle}
        note={wakeString(provider.suspendFidelity)}
        disabled={creating}
        onChange={(idle) => edit({ idle })}
      />
      <PeriodFields
        kind="resting"
        draft={form.resting}
        note={null}
        disabled={creating}
        onChange={(resting) => edit({ resting })}
      />
      <Price
        price={price}
        paidFrom={paidFromLabel(stageConfigurationCopy(configuration))}
        note={needsCredits || price === null ? clause("price") : null}
        warns={needsCredits}
        onAddCredits={
          needsCredits && offersCredits
            ? () =>
                void Linking.openURL(
                  sandboxAddCreditsUrl(environment.signInUrl, configuration),
                )
            : null
        }
      />
      <View style={{ gap: 12 }}>
        {problem !== null && <Refusal>{problem}</Refusal>}
        <MainButton
          label="Create sandbox"
          busy={creating}
          disabled={shape === null}
          onPress={() => void create()}
        />
      </View>
    </>
  );
}

function ListedSizes({
  catalogue,
  provider,
  shapes,
  form,
  committed,
  problems,
  readiness,
  disabled,
  onPick,
  onEdit,
  onCommit,
}: {
  catalogue: SandboxCatalogue;
  provider: SandboxCatalogueProvider;
  shapes: readonly SandboxShapeRung[];
  form: ShapeForm;
  committed: boolean;
  problems: SizeProblems;
  readiness: string | null;
  disabled: boolean;
  onPick: (fields: Partial<ShapeForm>) => void;
  onEdit: (fields: Partial<ShapeForm>) => void;
  onCommit: () => void;
}) {
  const selected = rungOfForm(form, shapes);
  const grows = selected?.grows !== undefined;
  const options = selectableFormSizes(
    provider,
    shapes,
    selected,
    grows ? form.diskGb : form.growingDiskGb,
  );
  // A partial disk value can name a fixed size before the edit ends.
  const diskLocked = !grows && committed;
  const hint = [selected === null ? null : growthLine(selected), readiness]
    .filter((line) => line !== null)
    .join("\n");
  return (
    <>
      <Group
        title="Size"
        footer={
          problems.size === null ? hint : <Refusal>{problems.size}</Refusal>
        }
      >
        {options.map(({ rung, diskGb }) => {
          // Priced in the form's region, at the disk picking it will use.
          const size = {
            os: form.os,
            region: form.region,
            cpus: rung.cpus,
            memoryMb: rung.memoryMb,
            diskMb: Number(diskGb) * MB_PER_GIB,
          };
          return (
            <Row
              key={rungKey(rung)}
              label={sandboxShapeLabel(rung.cpus, rung.memoryMb)}
              detail={sizeDetail(catalogue, size) ?? undefined}
              value={stagePriceLabel(catalogue, size) ?? undefined}
              checked={selected !== null && rungKey(selected) === rungKey(rung)}
              chevron={false}
              disabled={disabled}
              onPress={() =>
                onPick({
                  ...rungFields(rung),
                  diskGb,
                  ...(rung.grows === undefined && grows
                    ? { growingDiskGb: form.diskGb }
                    : {}),
                })
              }
            />
          );
        })}
      </Group>
      <NumberField
        label="Disk in GB"
        value={form.diskGb}
        note={diskLocked ? DISK_SET_BY_SIZE : null}
        refusal={problems.disk}
        disabled={disabled || diskLocked}
        onChange={(diskGb) => onEdit({ diskGb })}
        onCommit={onCommit}
      />
    </>
  );
}

/** The numbers of a provider that lists no sizes. */
function FreeSize({
  form,
  problems,
  readiness,
  disabled,
  onEdit,
  onCommit,
}: {
  form: ShapeForm;
  problems: SizeProblems;
  readiness: string | null;
  disabled: boolean;
  onEdit: (fields: Partial<ShapeForm>) => void;
  onCommit: () => void;
}) {
  return (
    <>
      <NumberField
        label="vCPU"
        value={form.cpus}
        note={null}
        refusal={problems.cpus}
        disabled={disabled}
        onChange={(cpus) => onEdit({ cpus })}
        onCommit={onCommit}
      />
      <NumberField
        label="Memory in GB"
        value={form.memoryGb}
        note={null}
        refusal={problems.memory}
        disabled={disabled}
        onChange={(memoryGb) => onEdit({ memoryGb })}
        onCommit={onCommit}
      />
      <NumberField
        label="Disk in GB"
        value={form.diskGb}
        note={readiness}
        refusal={problems.disk}
        disabled={disabled}
        onChange={(diskGb) => onEdit({ diskGb })}
        onCommit={onCommit}
      />
    </>
  );
}

function NumberField({
  label,
  value,
  note,
  refusal,
  disabled,
  onChange,
  onCommit,
}: {
  label: string;
  value: string;
  note: string | null;
  refusal: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
  onCommit: () => void;
}) {
  return (
    <Group
      title={label}
      footer={refusal === null ? note : <Refusal>{refusal}</Refusal>}
    >
      <Field
        label={label}
        value={value}
        keyboard="decimal-pad"
        disabled={disabled}
        onChange={onChange}
        onBlur={onCommit}
      />
    </Group>
  );
}

const fromPrice = (price: StagePrice, dollars: string) =>
  `${price.exact ? "" : "from "}${dollars} an hour`;

/** What the sandbox costs awake and asleep, and whose credits pay. */
function Price({
  price,
  paidFrom,
  note,
  warns,
  onAddCredits,
}: {
  /** Null where this server prices no such size. */
  price: StagePrice | null;
  paidFrom: string;
  note: string | null;
  warns: boolean;
  onAddCredits: (() => void) | null;
}) {
  const offer = price?.offer ?? null;
  const grows =
    offer !== null &&
    formatSandboxDollars(offer.startAwakeMc) !==
      formatSandboxDollars(offer.ceilingAwakeMc);
  const suspended =
    price === null
      ? NO_PRICE
      : fromPrice(price, restingRateDollars(price.suspendedMcPerHour));
  const stopped =
    price === null
      ? NO_PRICE
      : fromPrice(price, restingRateDollars(price.stoppedMcPerHour));
  return (
    <Group
      title="What it costs"
      footer={warns && note !== null ? <Refusal>{note}</Refusal> : note}
    >
      <Row
        label="Awake"
        detail={grows ? "more as it grows" : undefined}
        value={
          price === null
            ? NO_PRICE
            : fromPrice(
                price,
                awakePriceDollars(price.awakeMcPerHour, price.offer),
              )
        }
      />
      {suspended === stopped ? (
        <Row
          label="Asleep"
          detail={price === null ? undefined : "suspended or stopped"}
          value={suspended}
        />
      ) : (
        <>
          <Row label="Suspended" value={suspended} />
          <Row label="Stopped" value={stopped} />
        </>
      )}
      <Row label="Paid from" value={paidFrom} />
      {onAddCredits !== null && (
        <Row label="Add credits" symbol="creditcard" onPress={onAddCredits} />
      )}
    </Group>
  );
}
