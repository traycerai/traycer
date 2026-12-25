import { useState } from "react";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import type { Environment } from "../../environments";
import {
  Choice,
  confirmDestructive,
  Field,
  Group,
  MainButton,
  Note,
  Page,
  Pending,
  Row,
} from "../../controls";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { hostSymbol } from "../hosts/parts";
import { FlagRows } from "./flags";
import { HostVariables } from "./host";
import { osLabels, useMembers, type MemberHost } from "./hosts";
import {
  itemAt,
  itemsOf,
  sameItem,
  type ConfigurationItem,
  type Items,
} from "./items";
import { Problem, useSheetWrite, VariableSheet } from "./sheet";
import {
  itemWriter,
  mayEdit,
  noShell,
  sameShell,
  shellValue,
  shellWords,
  variableValue,
  type Shell,
} from "./values";

const systems: readonly EnvironmentOs[] = ["any", "linux", "macos", "windows"];

/** The variables and shell every computer running one environment gets. */
export function EnvironmentShell({
  environment,
}: {
  environment: Environment;
}) {
  const { computer, present, push } = useSettings();
  const items = itemsOf(computer, environment.id);
  const reading = useCell(items.cell);
  const members = useMembers();
  const [os, setOs] = useState<EnvironmentOs>("any");
  const canEdit = mayEdit(environment);
  const reached = members.hosts.filter(
    (host) => os === "any" || host.os === os,
  );
  const intro =
    environment.kind === "personal"
      ? "Plain values every computer and sandbox running Personal gets, and the shell agents run in."
      : `Plain values every host running ${environment.label} gets, and the shell agents run in.`;
  const saveLabel = `Save for ${environment.label}`;

  function edit(rows: readonly ConfigurationItem[], item: ConfigurationItem) {
    const write = itemWriter(items, item);
    const value = variableValue(item.value);
    present({
      title: rowName(item),
      detents: "fit",
      body: (
        <VariableSheet
          step={null}
          form={{
            name: item.key,
            value,
            placeholder: "",
            taken: [],
            allowUnset: true,
            noticesSpaces: false,
            saveLabel,
            note: members.usedBy("variable", item.key, item.os, rows),
            save: (_, next) => write(item, { value: next }),
            remove: {
              label: `Remove ${item.key}`,
              title: `Remove ${item.key}?`,
              message: `Hosts running ${environment.label} stop getting this value.`,
              action: "Remove",
              run: () => write(item, null),
            },
          }}
        />
      ),
    });
  }

  function add(rows: readonly ConfigurationItem[]) {
    const write = itemWriter(items, null);
    present({
      title: "Add a variable",
      detents: "fit",
      body: (
        <VariableSheet
          step={null}
          form={{
            name: null,
            value: null,
            placeholder: "NODE_ENV",
            taken: rows
              .filter(
                (item) =>
                  item.kind === "variable" && sameItem(item, { ...item, os }),
              )
              .map((item) => item.key),
            allowUnset: true,
            noticesSpaces: false,
            saveLabel,
            note: osLabels[os],
            save: (key, value) =>
              write({ kind: "variable", key, os }, { value }),
            remove: null,
          }}
        />
      ),
    });
  }

  const { data } = reading;
  const shell =
    data === null ? null : itemAt(data, { kind: "shell", key: "shell", os });
  const variables = (data ?? [])
    .filter(
      (item) => item.kind === "variable" && (os === "any" || item.os === os),
    )
    .toSorted((left, right) => left.key.localeCompare(right.key));
  return (
    <Page refresh={reading.refresh}>
      <Note>{canEdit ? intro : `${intro} View only.`}</Note>
      <Group>
        <Choice
          label="Operating system"
          options={systems}
          value={os}
          display={(value) => osLabels[value]}
          onChange={setOs}
        />
        {reached.length > 0 && (
          <Row
            label="Choose host"
            detail="Set values for one host only."
            onPress={() =>
              push({
                title: "Choose host",
                body: <HostList hosts={reached} />,
              })
            }
          />
        )}
      </Group>
      {(data === null || reading.failed) && (
        <Pending label="variables and shells" reading={reading} />
      )}
      {data !== null && (
        <>
          <Group title="Variables">
            {variables.length === 0 && <Row label="No variables." disabled />}
            {variables.map((item) => (
              <Row
                key={`${item.key}:${item.os}`}
                label={os === "any" ? rowName(item) : item.key}
                detail={
                  members.usedBy("variable", item.key, item.os, data) ??
                  undefined
                }
                value={variableValue(item.value) ?? "Unset"}
                onPress={canEdit ? () => edit(data, item) : undefined}
              />
            ))}
            {canEdit && (
              <Row
                label="Add a variable"
                symbol="plus"
                chevron={false}
                onPress={() => add(data)}
              />
            )}
          </Group>
          <Group title="Shell">
            <Row
              label={
                shell === null
                  ? "No shell set."
                  : shellWords(shellValue(shell.value))
              }
              detail={members.usedBy("shell", "shell", os, data) ?? undefined}
              onPress={
                canEdit
                  ? () =>
                      present({
                        title: `Shell · ${osLabels[os]}`,
                        detents: [0.6, 1],
                        body: (
                          <ShellSheet
                            items={items}
                            item={shell}
                            os={os}
                            saveLabel={saveLabel}
                          />
                        ),
                      })
                  : undefined
              }
            />
          </Group>
        </>
      )}
    </Page>
  );
}

function rowName({ key, os }: ConfigurationItem): string {
  return isAllOs(os) ? key : `${key} · ${osLabels[os]}`;
}

function HostList({ hosts }: { hosts: readonly MemberHost[] }) {
  const { push } = useSettings();
  return (
    <Page>
      <Group>
        {hosts.map(({ row, os }) => (
          <Row
            key={row.hostId}
            label={row.displayLabel}
            detail={[os === null ? null : osLabels[os], row.statusWord]
              .filter(Boolean)
              .join(" · ")}
            symbol={hostSymbol(row)}
            onPress={() =>
              push({
                title: row.displayLabel,
                body: (
                  <Page>
                    <HostVariables
                      target={{
                        hostId: row.hostId,
                        name: row.displayLabel,
                        away: !row.isOnline,
                      }}
                    />
                  </Page>
                ),
              })
            }
          />
        ))}
      </Group>
    </Page>
  );
}

function ShellSheet({
  items,
  item,
  os,
  saveLabel,
}: {
  items: Items;
  item: ConfigurationItem | null;
  os: EnvironmentOs;
  saveLabel: string;
}) {
  const saved = item === null ? noShell : shellValue(item.value);
  const [send] = useState(() => itemWriter(items, item));
  const [shell, setShell] = useState<Shell>(saved);
  const { writing, problem, write } = useSheetWrite();
  const address = item ?? { kind: "shell", key: "shell", os };
  const changed = !sameShell(shell, saved);
  return (
    <Page>
      <Group>
        <Field
          label="Shell path"
          placeholder="/bin/zsh"
          value={shell.path}
          disabled={writing}
          onChange={(path) => setShell((held) => ({ ...held, path }))}
        />
      </Group>
      <Group title="Startup flags">
        <FlagRows
          args={shell.args}
          disabled={writing}
          onChange={(args) => setShell((held) => ({ ...held, args }))}
        />
      </Group>
      {problem !== null && <Problem>{problem}</Problem>}
      <MainButton
        label={saveLabel}
        busy={writing}
        disabled={!changed || shell.path.trim().length === 0}
        onPress={() =>
          void write(() =>
            send(address, { path: shell.path, args: [...shell.args] }),
          )
        }
      />
      {(changed || item !== null) && (
        <Group>
          {changed && (
            <Row
              label="Reset"
              chevron={false}
              disabled={writing}
              onPress={() => setShell(saved)}
            />
          )}
          {item !== null && (
            <Row
              label="Remove"
              destructive
              disabled={writing}
              onPress={() =>
                confirmDestructive({
                  title: "Remove this shell?",
                  message: `${osLabels[os]}: hosts stop getting this shell.`,
                  action: "Remove",
                  onConfirm: () => void write(() => send(address, null)),
                })
              }
            />
          )}
        </Group>
      )}
    </Page>
  );
}
