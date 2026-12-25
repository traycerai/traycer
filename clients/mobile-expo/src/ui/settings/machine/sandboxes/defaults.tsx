import { notificationAsync, NotificationFeedbackType } from "expo-haptics";
import { useState, type ReactNode } from "react";
import { configurationWriteIssue } from "@/components/settings/environment/configuration-write-issue";
import {
  SANDBOX_PERIOD_LABEL,
  sandboxPeriodDraft,
  sandboxPeriodLabel,
  sandboxPeriodMinutes,
  sandboxPeriodRefusal,
  type SandboxPageConfiguration,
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
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { readConfigurationMembers } from "@traycer-clients/shared/environment/configuration-members";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import {
  Group,
  MainButton,
  Note,
  Page,
  Pending,
  Row,
  useReading,
} from "../../controls";
import { useBarButtons, useSettings } from "../../frame";
import { useCell } from "../cell";
import { askSignIn } from "./menu";
import {
  environmentOf,
  mayChange,
  useSandboxService,
  type Configurations,
} from "./model";
import { ReadFailed, Refusal } from "./parts";
import { PeriodFields } from "./period";
import { idleDraft, sizeDetail } from "./shape";

const sizeLabel = (size: StageSize) =>
  `${sandboxOsLabel(size.os)} · ${sandboxShapeLabel(size.cpus, size.memoryMb)}`;

/** What a size that cannot be changed says: what it grows to, and its price. */
function readOnlyDetail(catalogue: SandboxCatalogue, size: StageSize): string {
  const growth = sandboxGrowthLabel(
    size.cpus,
    size.memoryMb,
    stageGrowth(catalogue, size),
  );
  return [
    growth === null ? null : sentenceCase(growth),
    stagePriceLabel(catalogue, size),
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/** A size's key, at the same geometry as its quote and saved defaults. */
function sizeKey(catalogue: SandboxCatalogue, size: StageSize): string {
  const provider = stageProviderForShape(catalogue, size);
  const quoted =
    provider === null ? null : (stageQuotedSize(provider, size)?.shape ?? null);
  return [
    size.os,
    quoted?.cpus ?? size.cpus,
    quoted?.memoryMb ?? size.memoryMb,
    quoted?.diskMb ?? size.diskMb ?? "",
  ].join(":");
}

/** The size and idle times a new sandbox starts with, for a whole environment. */
export function SandboxDefaults({
  tabs,
  configuration,
  configurations,
}: {
  tabs: ReactNode;
  configuration: SandboxPageConfiguration;
  configurations: Configurations;
}) {
  const service = useSandboxService();
  const environment = environmentOf(configurations, configuration);
  const environments = useCell(service.fleet.environments);
  const catalogue = useCell(service.catalogue);
  const saved = useCell(
    environment === null
      ? null
      : service.defaults.of(environment.environmentId),
  );
  // Held here, not in the form: a conflict reads the defaults again, and the
  // form mounted on them still says why the save did not land.
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useBarButtons("right", []);

  const name =
    configuration.kind === "team" ? configuration.teamName : "Personal";
  const editor = mayChange(environment);

  async function save(
    environmentId: string,
    revision: number | null,
    defaults: SandboxConfigurationDefaults,
  ) {
    if (service.account === null) {
      askSignIn();
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      const issue = configurationWriteIssue(
        await service.saveDefaults(environmentId, revision, defaults),
      );
      if (issue === null)
        void notificationAsync(NotificationFeedbackType.Success);
      else
        setProblem(
          issue.kind === "conflict"
            ? `Changed by ${issue.changedBy ?? "another member"} a moment ago`
            : issue.kind === "refused"
              ? issue.line
              : "You no longer have access to change these settings.",
        );
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : "Couldn't save these defaults.",
      );
    } finally {
      setSaving(false);
    }
  }

  const body = (() => {
    if (saved.failed && saved.data === null)
      return (
        <ReadFailed
          label="Couldn't read these defaults."
          error={saved.error}
          busy={saved.loading}
          onRetry={() => void saved.refresh()}
        />
      );
    if (catalogue.failed && catalogue.data === null)
      return (
        <ReadFailed
          label="Couldn't load sizes and regions."
          error={catalogue.error}
          busy={catalogue.loading}
          onRetry={() => void catalogue.refresh()}
        />
      );
    if (environments.failed && environments.data === null)
      return <Pending label="your environments" reading={environments} />;
    if (saved.data === null || catalogue.data === null || environment === null)
      return <Pending label="these defaults" reading={catalogue} />;
    const { revision, defaults } = saved.data;
    const shape = configurationStageShape(catalogue.data, defaults);
    if (shape === null) return <Note>{SANDBOXES_CANT_BE_CREATED}</Note>;
    return editor ? (
      <DefaultsForm
        // A save, or a change made elsewhere, resets the form to what was read.
        key={revision ?? "none"}
        catalogue={catalogue.data}
        initial={shape}
        saving={saving}
        onSave={(next) => void save(environment.environmentId, revision, next)}
      />
    ) : (
      <DefaultsList catalogue={catalogue.data} shape={shape} />
    );
  })();

  return (
    <Page refresh={() => Promise.all([saved.refresh(), catalogue.refresh()])}>
      {tabs}
      <Note>{`Used when a new ${name} sandbox starts.`}</Note>
      {environment !== null && !editor && service.account !== null && (
        <Editors
          cloud={service.account.cloud}
          environmentId={environment.environmentId}
        />
      )}
      {body}
      {problem !== null && <Refusal>{problem}</Refusal>}
    </Page>
  );
}

/** Who can change what this person cannot. */
function Editors({
  cloud,
  environmentId,
}: {
  cloud: EnvironmentCloud;
  environmentId: string;
}) {
  const { open } = useSettings();
  const editors = useReading(`sandbox-editors:${environmentId}`, async () => {
    const names: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await readConfigurationMembers(
        cloud,
        environmentId,
        cursor,
        null,
      );
      for (const member of page.members) {
        const { effectiveRole: role } = member;
        if (
          (role === "admin" || role === "editor") &&
          member.inviteState !== "pending" &&
          member.displayName !== null
        )
          names.push(member.displayName);
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
    return names;
  });
  const line = editors.failed
    ? "Couldn't read who can change defaults."
    : editors.data === null
      ? "Loading editors and admins…"
      : `${editors.data.length === 0 ? "Editors and admins" : editors.data.join(", ")} can change defaults.`;
  return (
    <Group footer={line}>
      {editors.failed && (
        <Row
          label="Try again"
          symbol="arrow.clockwise"
          chevron={false}
          onPress={() => void editors.refresh()}
        />
      )}
      <Row
        label="Members"
        symbol="person.2"
        onPress={() => open("members", null)}
      />
    </Group>
  );
}

function DefaultsList({
  catalogue,
  shape,
}: {
  catalogue: SandboxCatalogue;
  shape: StageShape;
}) {
  return (
    <Group footer="Existing sandboxes keep their own settings.">
      <Row label={sizeLabel(shape)} detail={readOnlyDetail(catalogue, shape)} />
      <Row
        label={SANDBOX_PERIOD_LABEL.idle}
        value={sandboxPeriodLabel(shape.idleMinutes)}
      />
      <Row
        label={SANDBOX_PERIOD_LABEL.resting}
        value={
          shape.destroyAfterRestingMinutes === null
            ? "never"
            : sandboxPeriodLabel(shape.destroyAfterRestingMinutes)
        }
      />
    </Group>
  );
}

function DefaultsForm({
  catalogue,
  initial,
  saving,
  onSave,
}: {
  catalogue: SandboxCatalogue;
  initial: StageShape;
  saving: boolean;
  onSave: (defaults: SandboxConfigurationDefaults) => void;
}) {
  const options = configurationShapeOptions(catalogue);
  const initialKey = sizeKey(catalogue, initial);
  const [size, setSize] = useState(initialKey);
  const [idle, setIdle] = useState(() => idleDraft(initial.idleMinutes));
  const [resting, setResting] = useState(() =>
    sandboxPeriodDraft(initial.destroyAfterRestingMinutes),
  );
  const picked =
    options.find((option) => sizeKey(catalogue, option) === size) ?? null;
  const idleMinutes = sandboxPeriodMinutes(idle);
  const restingMinutes = sandboxPeriodMinutes(resting);
  const changed =
    size !== initialKey ||
    idleMinutes !== initial.idleMinutes ||
    restingMinutes !== initial.destroyAfterRestingMinutes;
  const refused =
    idleMinutes === null ||
    sandboxPeriodRefusal("idle", idle) !== null ||
    sandboxPeriodRefusal("resting", resting) !== null;
  const defaults =
    picked === null || refused
      ? null
      : stageShapeDefaults(catalogue, {
          ...picked,
          idleMinutes,
          destroyAfterRestingMinutes: restingMinutes,
        });
  return (
    <>
      <Group
        title="Size"
        footer={
          changed &&
          !refused &&
          defaults === null && <Refusal>Pick a size.</Refusal>
        }
      >
        {options.map((option) => {
          const key = sizeKey(catalogue, option);
          return (
            <Row
              key={key}
              label={sizeLabel(option)}
              detail={sizeDetail(catalogue, option) ?? undefined}
              value={stagePriceLabel(catalogue, option) ?? undefined}
              checked={key === size}
              chevron={false}
              disabled={saving}
              onPress={() => setSize(key)}
            />
          );
        })}
      </Group>
      <PeriodFields
        kind="idle"
        draft={idle}
        note={null}
        disabled={saving}
        onChange={setIdle}
      />
      <PeriodFields
        kind="resting"
        draft={resting}
        note="Existing sandboxes keep their own settings."
        disabled={saving}
        onChange={setResting}
      />
      <MainButton
        label="Save defaults"
        busy={saving}
        disabled={!changed || defaults === null}
        onPress={() => {
          if (defaults !== null) onSave(defaults);
        }}
      />
    </>
  );
}
