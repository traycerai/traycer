import { useEffect, useState } from "react";
import { Alert, Linking, Pressable, Text } from "react-native";
import {
  defaultShellArgs,
  isLoginShellFamily,
} from "@traycer/protocol/config/shell-family";
import type {
  ConfigDetectedShell,
  ConfigEnvEntry,
  ConfigShellGetResponseV11,
} from "@traycer/protocol/host/config/index";
import {
  shellAddSelection,
  shellRemoveSelection,
  shellRevertSelection,
  shellSetSelection,
} from "@/components/settings/panels/shell/shell-save-selection";
import { SHELL } from "@/components/settings/panels/shell-settings.definitions";
import { useAppearance } from "../../../appearance";
import {
  confirmDestructive,
  Field,
  Group,
  Note,
  Page,
  Pending,
  Row,
  rpc,
  Symbol,
  type Remote,
} from "../../controls";
import { useSettings } from "../../frame";
import { HostGate, type HostTarget } from "../access";
import { useCell } from "../cell";
import { shellConfigOf } from "./config";
import { FlagRows } from "./flags";
import { VariableSheet, type Written } from "./sheet";
import { programName, sameShell } from "./values";

const WSL_DOCS = "https://docs.traycer.ai/install#windows-via-wsl";

/** The variables and shell one computer keeps for itself. A page's body. */
export function ComputerShell({ target }: { target: HostTarget }) {
  return (
    <HostGate target={target}>
      {(remote) =>
        remote.unaryVersion("config.shell.get") === null ? (
          <Group footer="This host's version doesn't support remote configuration, so its shell configuration can't be changed from here. Update the host and this page fills in on its own.">
            <Row label={`${target.name} is running an older version`} />
          </Group>
        ) : (
          <Settings remote={remote} />
        )
      }
    </HostGate>
  );
}

/** One host's shell settings, and the one write they allow at a time. */
function useShellSettings(remote: Remote) {
  const cells = shellConfigOf(remote);
  const config = useCell(cells.config);
  const detected = useCell(cells.detected);
  const [writing, setWriting] = useState<string | null>(null);
  async function write(
    what: string,
    action: () => Promise<unknown>,
    failed: string,
  ) {
    if (writing !== null) return;
    setWriting(what);
    try {
      await action();
    } catch (error) {
      Alert.alert(failed, error instanceof Error ? error.message : undefined);
    }
    await Promise.all([cells.config.reread(), cells.detected.reread()]);
    setWriting(null);
  }
  return { config, detected, writing, write };
}

function Settings({ remote }: { remote: Remote }) {
  const { push } = useSettings();
  const { config, detected, writing, write } = useShellSettings(remote);
  const cell = shellConfigOf(remote).variables;
  const variables = useCell(cell);
  const { data } = config;
  if (data === null)
    return (
      <Pending
        label="this host's shell settings"
        reading={{
          failed: config.failed,
          refresh: async () => {
            await Promise.all([
              config.refresh(),
              detected.refresh(),
              variables.refresh(),
            ]);
          },
        }}
      />
    );
  const program = programName(data.path);
  const health = detected.data?.shells.find(
    (shell) => shell.path.toLowerCase() === data.path.toLowerCase(),
  )?.wslHealth;
  const saveFlags = (args: readonly string[]) =>
    void write(
      "flags",
      () => {
        const change = { path: null, args: [...args] };
        return rpc(remote, "config.shell.set", {
          ...change,
          selection: shellSetSelection(change, data),
          executableWriteGrant: null,
        });
      },
      "Couldn't update the shell configuration",
    );
  return (
    <>
      <Group
        title={SHELL.definitions.terminalShell.label}
        footer="Pick a shell, or add any program on this computer."
      >
        <Row
          label="Shell program"
          detail={[data.path, ...data.args].join(" ")}
          value={data.synthesised ? "System default" : program}
          busy={writing === "program"}
          onPress={() =>
            push({
              title: "Shell program",
              body: <ProgramPage remote={remote} />,
            })
          }
        />
      </Group>
      {health !== undefined && <WslProblem health={health} />}
      <Group
        title={`Startup flags for ${program}`}
        footer={
          isLoginShellFamily(data.path)
            ? "“-i -l” loads your full shell profile (PATH, aliases)."
            : `Passed to ${program} each time a terminal opens.`
        }
      >
        <FlagRows
          args={data.args}
          disabled={writing !== null}
          onChange={saveFlags}
        />
        <Row
          label="Restore default flags"
          symbol="arrow.counterclockwise"
          chevron={false}
          busy={writing === "flags"}
          disabled={
            writing !== null ||
            sameShell(data, {
              path: data.path,
              args: defaultShellArgs(data.path),
            })
          }
          onPress={() =>
            void write(
              "flags",
              () =>
                rpc(remote, "config.shell.revertArgs", {
                  path: data.path,
                  selection: shellRevertSelection(data.path, data),
                  executableWriteGrant: null,
                }),
              "Couldn't restore the default flags",
            )
          }
        />
      </Group>
      {variables.data === null ? (
        <Pending label="this host's variables" reading={variables} />
      ) : (
        <Variables
          remote={remote}
          entries={variables.data.entries}
          refresh={cell.reread}
        />
      )}
    </>
  );
}

function WslProblem({
  health,
}: {
  health: NonNullable<ConfigDetectedShell["wslHealth"]>;
}) {
  const missing = health === "not-installed";
  return (
    <Group
      footer={
        missing
          ? "wsl.exe on this computer is only the Windows installer stub, so a terminal tab opens, prints its usage text, and exits. Run the command from an elevated terminal, restart Windows, then re-detect shells."
          : "WSL runs, but no Linux distribution is registered, so a terminal tab exits immediately. Run the command, then re-detect shells."
      }
    >
      <Row
        label={
          missing
            ? "WSL isn't installed — terminals won't start"
            : "WSL has no Linux distribution — terminals won't start"
        }
        detail={missing ? "wsl --install" : "wsl --install -d Ubuntu"}
        symbol="exclamationmark.triangle"
      />
      <Row
        label="Install Traycer in WSL"
        symbol="arrow.up.forward"
        chevron={false}
        onPress={() => void Linking.openURL(WSL_DOCS)}
      />
    </Group>
  );
}

function Variables({
  remote,
  entries,
  refresh,
}: {
  remote: Remote;
  entries: readonly ConfigEnvEntry[];
  refresh: () => Promise<void>;
}) {
  const { environments, present } = useSettings();
  const running =
    environments.pick.kind === "personal"
      ? "Variables are plain values every computer and sandbox running Personal gets."
      : "Variables are plain values every host gets.";

  async function settle(
    action: () => Promise<unknown>,
    failed: string,
  ): Written {
    try {
      await action();
      return null;
    } catch (error) {
      return error instanceof Error && error.message.length > 0
        ? error.message
        : failed;
    } finally {
      await refresh();
    }
  }

  const open = (entry: ConfigEnvEntry | null) =>
    present({
      title: entry?.key ?? "Add a variable",
      detents: "fit",
      body: (
        <VariableSheet
          step={null}
          form={{
            name: entry?.key ?? null,
            value: entry?.value ?? null,
            placeholder: "OPENAI_API_KEY",
            taken: entries.map((held) => held.key),
            allowUnset: true,
            noticesSpaces: true,
            saveLabel: "Save",
            note: null,
            save: (key, value) =>
              settle(
                () =>
                  rpc(remote, "config.env.set", {
                    key,
                    value,
                    executableWriteGrant: null,
                  }),
                "Couldn't save the variable",
              ),
            remove:
              entry === null
                ? null
                : {
                    label: `Remove ${entry.key}`,
                    title: `Remove ${entry.key}?`,
                    message: "This takes effect after a restart.",
                    action: "Remove",
                    run: () =>
                      settle(
                        () =>
                          rpc(remote, "config.env.delete", { key: entry.key }),
                        "Couldn't remove the variable",
                      ),
                  },
          }}
        />
      ),
    });

  return (
    <Group
      title={SHELL.definitions.hostEnvironment.label}
      footer="Per-provider variables live in Settings → Providers."
    >
      {entries.length === 0 && <Row label={running} disabled />}
      {entries.map((entry) => (
        <Row
          key={entry.key}
          label={entry.key}
          value={entry.value ?? "Unset"}
          onPress={() => open(entry)}
        />
      ))}
      <Row
        label="Add a variable"
        symbol="plus"
        chevron={false}
        onPress={() => open(null)}
      />
    </Group>
  );
}

const notices = {
  "not-installed": "WSL not installed",
  "no-distro": "no Linux distribution",
} as const;

function noticeOf(shell: ConfigDetectedShell): string | null {
  if (shell.missing) return "not found";
  return shell.wslHealth === undefined ? null : notices[shell.wslHealth];
}

function windowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.includes("\\");
}

function samePath(left: string, right: string): boolean {
  return windowsPath(left) || windowsPath(right)
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

/** Every shell to choose from, the current one among them even if nothing found it. */
export function shellChoices(
  shells: readonly ConfigDetectedShell[],
  path: string,
): readonly ConfigDetectedShell[] {
  const listed = shells.some((shell) => samePath(shell.path, path));
  const all: readonly ConfigDetectedShell[] = listed
    ? shells
    : [
        ...shells,
        {
          name: programName(path),
          path,
          isDefault: false,
          source: "detected",
          missing: false,
        },
      ];
  return all.toSorted(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      left.path.localeCompare(right.path),
  );
}

function ProgramPage({ remote }: { remote: Remote }) {
  const { config, detected, writing, write } = useShellSettings(remote);
  const { data } = config;
  if (data === null)
    return (
      <Page>
        <Pending label="this host's shell settings" reading={config} />
      </Page>
    );
  const shells = detected.data?.shells ?? [];
  const system = shells.find((shell) => shell.isDefault) ?? null;
  const busy = writing !== null;
  return (
    <Page refresh={detected.refresh}>
      <Group footer={detected.failed ? "Couldn’t detect shells." : undefined}>
        {system !== null && (
          <ShellRow
            shell={{ ...system, name: "System default", source: "detected" }}
            detail={`${system.name} · ${system.path}`}
            checked={data.synthesised}
            disabled={busy}
            onPick={() =>
              void write(
                "program",
                () =>
                  rpc(remote, "config.shell.reset", {
                    executableWriteGrant: null,
                  }),
                "Couldn't use the system default shell",
              )
            }
            onRemove={null}
          />
        )}
        {shellChoices(shells, data.path).map((shell) => {
          const checked = !data.synthesised && samePath(shell.path, data.path);
          return (
            <ShellRow
              key={shell.path}
              shell={shell}
              detail={shell.path}
              checked={checked}
              disabled={busy}
              onPick={() => {
                if (!checked) pick(shell.path, data);
              }}
              onRemove={
                shell.source === "added" ? () => remove(shell, data) : null
              }
            />
          );
        })}
        <Row
          label={detected.loading ? "Detecting…" : "Re-detect shells"}
          symbol="arrow.clockwise"
          chevron={false}
          disabled={busy || detected.loading}
          onPress={() => void detected.refresh()}
        />
      </Group>
      <AddShell
        remote={remote}
        disabled={busy}
        onAdd={(path) =>
          void write(
            "program",
            () =>
              rpc(remote, "config.shell.add", {
                path,
                selection: shellAddSelection(path),
                executableWriteGrant: null,
              }),
            "Couldn't add that shell",
          )
        }
      />
    </Page>
  );

  function pick(path: string, held: ConfigShellGetResponseV11) {
    const change = { path, args: null };
    void write(
      "program",
      () =>
        rpc(remote, "config.shell.set", {
          ...change,
          selection: shellSetSelection(change, held),
          executableWriteGrant: null,
        }),
      "Couldn't update the shell configuration",
    );
  }

  function remove(shell: ConfigDetectedShell, held: ConfigShellGetResponseV11) {
    confirmDestructive({
      title: `Remove ${shell.name}?`,
      message: shell.path,
      action: "Remove",
      onConfirm: () =>
        void write(
          "program",
          () =>
            rpc(remote, "config.shell.remove", {
              path: shell.path,
              selection: shellRemoveSelection(shell.path, held),
              executableWriteGrant: null,
            }),
          "Couldn't remove that shell",
        ),
    });
  }
}

function ShellRow({
  shell,
  detail,
  checked,
  disabled,
  onPick,
  onRemove,
}: {
  shell: ConfigDetectedShell;
  detail: string;
  checked: boolean;
  disabled: boolean;
  onPick: () => void;
  onRemove: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const notice = noticeOf(shell);
  return (
    <Row
      label={shell.name}
      detail={notice === null ? detail : `${detail} · ${notice}`}
      chevron={false}
      checked={checked}
      // A terminal cannot start in a WSL that is not set up.
      disabled={disabled || shell.wslHealth !== undefined}
      onPress={onPick}
    >
      {onRemove !== null && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Remove ${shell.name}`}
          disabled={disabled}
          hitSlop={12}
          onPress={onRemove}
        >
          <Symbol name="minus.circle.fill" size={20} color={colors.error} />
        </Pressable>
      )}
    </Row>
  );
}

const PROBE_DELAY_MS = 250;

type Probe = { readonly exists: boolean; readonly executable: boolean };

function AddShell({
  remote,
  disabled,
  onAdd,
}: {
  remote: Remote;
  disabled: boolean;
  onAdd: (path: string) => void;
}) {
  const { colors } = useAppearance();
  const [input, setInput] = useState("");
  const [probed, setProbed] = useState<{ path: string; probe: Probe } | null>(
    null,
  );
  const path = input.trim();
  const absolute = path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
  useEffect(() => {
    if (!absolute) return;
    let current = true;
    const timer = setTimeout(() => {
      rpc(remote, "config.shell.probe", { path }).then(
        (probe) => {
          if (current) setProbed({ path, probe });
        },
        () => undefined,
      );
    }, PROBE_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [remote, path, absolute]);
  const probe = probed !== null && probed.path === path ? probed.probe : null;
  const usable = probe !== null && probe.exists && probe.executable;
  const status = probeWords(path, absolute, probe);
  return (
    <>
      <Group title="Add a shell">
        <Field
          label="Add a shell by path"
          placeholder="Absolute path to any program…"
          value={input}
          onChange={setInput}
          disabled={disabled}
          onSubmit={add}
        />
        <Row
          label="Add this shell"
          symbol="plus"
          chevron={false}
          disabled={disabled || !usable}
          onPress={add}
        />
      </Group>
      {status !== null && (
        <Note>
          <Text style={{ color: usable ? colors.success : colors.muted }}>
            {status}
          </Text>
        </Note>
      )}
    </>
  );
  function add() {
    if (!usable) return;
    onAdd(path);
    setInput("");
  }
}

export function probeWords(
  path: string,
  absolute: boolean,
  probe: Probe | null,
): string | null {
  if (path.length === 0) return null;
  if (!absolute) return "an absolute path is required";
  if (probe === null) return null;
  if (!probe.exists) return "not found on this computer";
  return probe.executable
    ? "✓ found · executable"
    : "found, but not executable";
}
