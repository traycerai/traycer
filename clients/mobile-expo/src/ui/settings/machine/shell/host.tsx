import { useEffect, useRef, useState } from "react";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { Environment } from "../../environments";
import {
  confirmDestructive,
  Field,
  Group,
  MainButton,
  Page,
  Pending,
  Row,
} from "../../controls";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import type { HostTarget } from "../access";
import { useFleet } from "../inventory";
import { ComputerShell } from "./computer";
import { itemsForHost, itemsOf, type ConfigurationItem } from "./items";
import { osOfHost, SaveAndNext, type FieldStep } from "./next";
import {
  overridesOf,
  overrideWriter,
  type OverrideAddress,
  type Overrides,
} from "./overrides";
import { Problem, useSheetWrite, VariableSheet } from "./sheet";
import {
  mayEdit,
  programName,
  sameShell,
  shellValue,
  shellWords,
  variableValue,
  type Shell,
} from "./values";

/**
 * One host's own variables and shell: what it takes from its environment, what
 * it does differently, and what only it has. The body of a page; a computer
 * whose settings are its own answers for itself.
 */
export function HostVariables({ target }: { target: HostTarget }) {
  return <HostPage target={target} arrival={null} />;
}

function HostPage({
  target,
  arrival,
}: {
  target: HostTarget;
  /** The setting whose editor opens with the page. */
  arrival: OverrideAddress | null;
}) {
  const { environments } = useSettings();
  const { selected } = environments;
  if (selected === null)
    return (
      <Pending
        label="variables and shells"
        reading={{
          failed: environments.state === "failed",
          refresh: async () => environments.retry(),
        }}
      />
    );
  return selected.kind === "local" ? (
    <ComputerShell target={target} />
  ) : (
    <HostOverrides environment={selected} target={target} arrival={arrival} />
  );
}

function HostOverrides({
  environment,
  target,
  arrival,
}: {
  environment: Environment;
  target: HostTarget;
  arrival: OverrideAddress | null;
}) {
  const { computer } = useSettings();
  const items = useCell(itemsOf(computer, environment.id).cell);
  const overrides = overridesOf(computer, environment.id, target.hostId);
  const own = useCell(overrides.cell);
  const failed = items.failed || own.failed;
  const pending = (
    <Pending
      label="variables and shell"
      reading={{
        failed,
        refresh: async () => {
          await Promise.all([items.refresh(), own.refresh()]);
        },
      }}
    />
  );
  // Before both answer, a value the host overrides would read as inherited.
  if (items.data === null || own.data === null) return pending;
  return (
    <>
      {failed && pending}
      <HostFields
        environment={environment}
        target={target}
        arrival={arrival}
        items={items.data}
        rows={own.data}
        overrides={overrides}
      />
    </>
  );
}

function HostFields({
  environment,
  target,
  arrival,
  items,
  rows,
  overrides,
}: {
  environment: Environment;
  target: HostTarget;
  arrival: OverrideAddress | null;
  items: readonly ConfigurationItem[];
  rows: readonly HostOverrideRow[];
  overrides: Overrides;
}) {
  const { present, push, back } = useSettings();
  const fleet = useFleet();
  const os = osOfHost(
    {
      summaries: useCell(fleet.summaries.of(environment.id)).data,
      hosts: useCell(fleet.hosts).data,
    },
    target.hostId,
  );
  const canEdit = mayEdit(environment);
  const from = `From ${environment.label}`;
  const saveLabel = `Save for ${target.name}`;
  const shared = itemsForHost(items, "variable", os);
  const added = rows
    .filter((row) => row.kind === "host_variable")
    .toSorted((left, right) => left.key.localeCompare(right.key));
  const inherited = shellValue(itemsForHost(items, "shell", os).at(0)?.value);
  const shell = rows.find((row) => row.kind === "shell") ?? null;

  const arriving = useRef(canEdit ? arrival : null);
  useEffect(() => {
    const field = arriving.current;
    arriving.current = null;
    if (field !== null) openField(field);
  });

  function overrideOf(key: string): HostOverrideRow | null {
    return (
      rows.find((row) => row.kind === "variable" && row.key === key) ?? null
    );
  }

  function openField({ kind, key }: OverrideAddress) {
    if (kind === "shell") {
      openShell();
      return;
    }
    const item = shared.find((other) => other.key === key);
    const row = added.find((other) => other.key === key);
    if (item !== undefined) openShared(item, overrideOf(key));
    else if (row !== undefined) openOwn(row);
  }

  function stepFrom(address: OverrideAddress): FieldStep {
    return {
      environmentId: environment.id,
      target,
      address,
      go({ hostId, name }) {
        back();
        back();
        push({
          title: "Variables & shells",
          body: (
            <Page>
              <HostPage
                target={{ hostId, name, away: false }}
                arrival={address}
              />
            </Page>
          ),
        });
      },
    };
  }

  function openShell() {
    present({
      title: "Shell",
      detents: [0.6, 1],
      body: (
        <HostShellSheet
          environment={environment}
          target={target}
          overrides={overrides}
          override={shell}
          inherited={inherited}
          saveLabel={saveLabel}
          step={stepFrom(shellAddress)}
        />
      ),
    });
  }

  function openShared(
    item: ConfigurationItem,
    override: HostOverrideRow | null,
  ) {
    const { write } = overrideWriter(overrides, override);
    const address: OverrideAddress = { kind: "variable", key: item.key };
    const theirs = variableValue(item.value);
    const value = override === null ? theirs : variableValue(override.value);
    present({
      title: item.key,
      detents: "fit",
      body: (
        <VariableSheet
          step={stepFrom(address)}
          form={{
            name: item.key,
            value: value ?? "",
            placeholder: "",
            taken: [],
            allowUnset: false,
            noticesSpaces: false,
            saveLabel,
            note: override === null ? from : "Overridden here",
            save: (_, next) => write(address, { value: next ?? "" }),
            remove:
              override === null
                ? null
                : {
                    ...resetWords(
                      environment,
                      target,
                      item.key,
                      value ?? "Unset",
                      theirs ?? "Unset",
                    ),
                    action: `Use ${environment.label}’s value on ${target.name}`,
                    run: () => write(address, null),
                  },
          }}
        />
      ),
    });
  }

  function openOwn(row: HostOverrideRow | null) {
    const { write } = overrideWriter(overrides, row);
    const value = row === null ? "" : (variableValue(row.value) ?? "");
    present({
      title: row === null ? "Add a variable" : row.key,
      detents: "fit",
      body: (
        <VariableSheet
          step={
            row === null
              ? null
              : stepFrom({ kind: "host_variable", key: row.key })
          }
          form={{
            name: row?.key ?? null,
            value,
            placeholder: "NODE_ENV",
            taken: [...shared, ...added].map((held) => held.key),
            allowUnset: false,
            noticesSpaces: false,
            saveLabel,
            note: "This host only",
            save: (key, next) =>
              write({ kind: "host_variable", key }, { value: next ?? "" }),
            remove:
              row === null
                ? null
                : {
                    label: `Remove ${row.key}`,
                    title: `Remove ${row.key}?`,
                    message: `${target.name} stops getting this value.`,
                    action: "Remove",
                    run: () =>
                      write({ kind: "host_variable", key: row.key }, null),
                  },
          }}
        />
      ),
    });
  }

  return (
    <>
      <Group title="Variables">
        {shared.length + added.length === 0 && (
          <Row label="No variables." disabled />
        )}
        {shared.map((item) => {
          const override = overrideOf(item.key);
          return (
            <Row
              key={item.key}
              label={item.key}
              detail={override === null ? from : "Overridden here"}
              value={variableValue((override ?? item).value) ?? "Unset"}
              onPress={canEdit ? () => openShared(item, override) : undefined}
            />
          );
        })}
        {added.map((row) => (
          <Row
            key={`own:${row.key}`}
            label={row.key}
            detail="This host only"
            value={variableValue(row.value) ?? "Unset"}
            onPress={canEdit ? () => openOwn(row) : undefined}
          />
        ))}
        {canEdit && (
          <Row
            label="Add a variable"
            symbol="plus"
            chevron={false}
            onPress={() => openOwn(null)}
          />
        )}
      </Group>
      <Group title="Shell">
        <Row
          label={shellWords(
            shell === null ? inherited : shellValue(shell.value),
          )}
          detail={shell === null ? from : "Overridden here"}
          onPress={canEdit ? openShell : undefined}
        />
      </Group>
    </>
  );
}

function resetWords(
  environment: Environment,
  target: HostTarget,
  setting: string,
  now: string,
  then: string,
) {
  return {
    label: "Use default",
    title: `Use the ${environment.label} default?`,
    message: `This removes ${target.name}’s override for ${setting}. Other hosts keep their settings.\n\nOn ${target.name} now: ${now}\nFrom ${environment.label}: ${then}`,
  };
}

const shellAddress: OverrideAddress = { kind: "shell", key: "shell" };

const presets = ["/bin/zsh", "/bin/bash", "/usr/local/bin/fish"] as const;

function HostShellSheet({
  environment,
  target,
  overrides,
  override,
  inherited,
  saveLabel,
  step,
}: {
  environment: Environment;
  target: HostTarget;
  overrides: Overrides;
  override: HostOverrideRow | null;
  inherited: Shell;
  saveLabel: string;
  step: FieldStep;
}) {
  const saved = override === null ? inherited : shellValue(override.value);
  const [writer] = useState(() => overrideWriter(overrides, override));
  const [path, setPath] = useState(saved.path);
  const sheet = useSheetWrite();
  const { writing, advancing, problem, write } = sheet;
  const typed = path.trim();
  const reset = resetWords(
    environment,
    target,
    "the shell",
    shellWords(saved),
    shellWords(inherited),
  );
  const unchanged = typed.length === 0 || typed === saved.path.trim();

  function save() {
    const basis = writer.basis();
    // A path is saved with the arguments of the row it was typed over.
    const { args } = basis === null ? inherited : shellValue(basis.value);
    const next = { path: typed, args };
    const follows = sameShell(next, {
      ...inherited,
      path: inherited.path.trim(),
    });
    return writer.write(
      shellAddress,
      follows ? null : { path: typed, args: [...args] },
    );
  }

  return (
    <Page>
      <Group>
        {presets.map((preset) => (
          <Row
            key={preset}
            label={programName(preset)}
            detail={preset}
            chevron={false}
            checked={typed === preset}
            disabled={writing}
            onPress={() => setPath(preset)}
          />
        ))}
        <Field
          label={`Shell path on ${target.name}`}
          placeholder={programName(saved.path) || "None"}
          value={path}
          onChange={setPath}
          disabled={writing}
        />
      </Group>
      {problem !== null && <Problem>{problem}</Problem>}
      <MainButton
        label={saveLabel}
        busy={writing && !advancing}
        disabled={unchanged || advancing}
        onPress={() => void write(save)}
      />
      <SaveAndNext step={step} sheet={sheet} disabled={unchanged} save={save} />
      {override !== null && (
        <Group>
          <Row
            label={reset.label}
            destructive
            disabled={writing}
            onPress={() =>
              confirmDestructive({
                title: reset.title,
                message: reset.message,
                action: `Use ${environment.label}’s shell on ${target.name}`,
                onConfirm: () =>
                  void write(() => writer.write(shellAddress, null)),
              })
            }
          />
        </Group>
      )}
    </Page>
  );
}
