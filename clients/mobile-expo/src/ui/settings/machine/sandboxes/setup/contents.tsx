import { useMemo, useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type {
  SandboxSetupVersion,
  SandboxSetupVersionStatus,
} from "@/components/sandbox-setup/sandbox-setup-account";
import {
  isPlainSandboxSetupCheck,
  isSandboxSetupCheckNotRun,
  sandboxSetupCheckCounts,
  sandboxSetupCheckRunners,
  sandboxSetupChecksNotRun,
  sandboxSetupComparedVersionId,
  sandboxSetupFailingChecks,
  sandboxSetupInstalledTools,
  sandboxSetupSavedTools,
  sandboxSetupScriptFile,
  sandboxSetupToolChanges,
  sandboxSetupVersionName,
  type SandboxSetupCheck,
  type SandboxSetupInstalledTool,
} from "@/components/sandbox-setup/sandbox-setup-card-model";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import { sentenceCase } from "@/lib/sandboxes/sandbox-strings";
import { plural } from "@/lib/task-move/task-move-dependencies";
import { listWords } from "@/lib/task-move/task-move-overview";
import { useAppearance } from "../../../../appearance";
import { MONO } from "../../../../resources/files/CodeView";
import { useDiffPreferences } from "../../../../resources/files/preferences";
import { parsePatch } from "../../../../resources/diff/lines";
import { PatchScreen } from "../../../../resources/diff/PatchScreen";
import { useNavigator, type Navigator } from "../../../../shell/navigator";
import { Group, Page, Row, Segments } from "../../../controls";
import { useCell } from "../../cell";
import { ImageLine, VersionImage, useVersionImage } from "./image";
import { openLog } from "./log";
import { useOnSave } from "./on-save";
import { Blank, Standing } from "./parts";
import type { SetupStore } from "./store";

/** It can no longer be decided, so nothing in it calls for attention. */
const isPast = ({ state, replacedBy }: SandboxSetupVersionStatus) =>
  state === "discarded" || replacedBy !== undefined;

/**
 * What a version of the setup holds: what it installs, how its checks went, its
 * script, its image once it is saved, and what saving it sets off before that.
 *
 * `compact` draws one row for each on the caller's own card, and opens the rest
 * on a second page. It needs the shell's navigator and nothing of Settings.
 */
export function VersionContents({
  store,
  version,
  compact,
}: {
  store: SetupStore;
  version: SandboxSetupVersion;
  compact: boolean;
}) {
  const onSave = useOnSave(store, version, compact);
  return compact ? (
    <>
      <Rows store={store} version={version} />
      {onSave !== null && <Row label="On save" detail={onSave.join("\n")} />}
    </>
  ) : (
    <>
      <Installs store={store} version={version} />
      <Checks version={version} />
      <Script version={version} />
      <VersionImage store={store} version={version} />
      {onSave !== null && (
        <Group title="On save">
          <Blank>{onSave.join("\n\n")}</Blank>
        </Group>
      )}
    </>
  );
}

function openPage(navigator: Navigator, title: string, body: ReactNode) {
  navigator.push({ title, render: () => <Page>{body}</Page> });
}

function Rows({
  store,
  version,
}: {
  store: SetupStore;
  version: SandboxSetupVersion;
}) {
  const navigator = useNavigator();
  const { tools, packages } = useInstalls(store, version);
  const script = useScriptChange(version, "saved");
  const saved = useVersionImage(store, version);
  const logBuildId = saved?.logBuildId ?? null;
  const { checks } = version.content.card;
  const failing = isPast(version)
    ? 0
    : sandboxSetupFailingChecks(version.content).length;
  const empty = tools.length === 0 && packages.length === 0;
  const { previousScript } = version;
  return (
    <>
      <Row
        label="Installs"
        detail={installsSummary(tools, packages)}
        onPress={
          empty
            ? undefined
            : () =>
                openPage(
                  navigator,
                  "Installs",
                  <Installs store={store} version={version} />,
                )
        }
      />
      <Row
        label="Checks"
        detail={
          <Standing
            tone={failing > 0 ? "destructive" : null}
            state={failing > 0 ? checksSummary(version) : null}
            about={failing > 0 ? null : checksSummary(version)}
          />
        }
        onPress={
          checks.length === 0
            ? undefined
            : () => openPage(navigator, "Checks", <Checks version={version} />)
        }
      />
      <Row
        label="Script"
        detail={script.changed ? <Counts {...script} /> : "No changes"}
        onPress={
          previousScript !== undefined
            ? () => openPage(navigator, "Script", <Script version={version} />)
            : script.changed
              ? () => openChange(navigator, version, script.patch)
              : undefined
        }
      />
      {saved !== null && (
        <Row
          label="Image"
          detail={<ImageLine saved={saved} />}
          onPress={
            logBuildId === null
              ? undefined
              : () => openLog(navigator, store, logBuildId)
          }
        />
      )}
    </>
  );
}

/** Marks tools as new only once the setup it was written against is read. */
function useInstalls(store: SetupStore, version: SandboxSetupVersion) {
  const baseId = sandboxSetupComparedVersionId(version);
  const base = useCell(baseId === null ? null : store.version(baseId));
  return {
    tools: sandboxSetupInstalledTools(
      version.content,
      sandboxSetupSavedTools(version, base.data?.value),
    ),
    packages: version.content.card.systemPackages ?? [],
  };
}

/** "3 tools: 1 new, node 26 → 24 · 2 OS packages" */
function installsSummary(
  tools: readonly SandboxSetupInstalledTool[],
  packages: readonly string[],
): string {
  const changes = sandboxSetupToolChanges(tools);
  const count = plural(tools.length, "tool", "tools");
  return [
    changes.length === 0 ? count : `${count}: ${changes.join(", ")}`,
    ...(packages.length === 0
      ? []
      : [plural(packages.length, "OS package", "OS packages")]),
  ].join(" · ");
}

/** Only the chat a proposal was made in, on its sandbox, shows it `ready`. */
const PACKAGES_NOTE: Record<SandboxSetupVersion["state"], string> = {
  ready:
    "This sandbox already has them: they were installed here while the proposal was checked, and Discard does not remove them.",
  sent: "The sandbox it was proposed on already has them: they were installed there while the proposal was checked, and stay there if it is not saved.",
  approved:
    "The sandbox it was proposed on already has them: they were installed there while the proposal was checked.",
  discarded:
    "The sandbox it was proposed on still has them: they were installed there while the proposal was checked.",
};

function Installs({
  store,
  version,
}: {
  store: SetupStore;
  version: SandboxSetupVersion;
}) {
  const { tools, packages } = useInstalls(store, version);
  return (
    <>
      <Group title="Installs" footer={installsSummary(tools, packages)}>
        {tools.length === 0 ? (
          <Row label="No tools" />
        ) : (
          tools.map((tool) => (
            <Row
              key={`${tool.tool} ${tool.version}`}
              label={tool.tool}
              value={
                tool.replaces === null
                  ? tool.version
                  : `${tool.replaces} → ${tool.version}`
              }
              detail={[
                tool.isNew ? "New" : null,
                tool.unpinned
                  ? "Unpinned: the newest release at each build"
                  : tool.versionFrom,
                tool.repositories.join(", "),
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          ))
        )}
      </Group>
      {packages.length > 0 && (
        <Group
          title="OS packages, for new sandboxes"
          footer={PACKAGES_NOTE[version.state]}
        >
          <Blank>{packages.join(", ")}</Blank>
        </Group>
      )}
    </>
  );
}

function runnersWords({
  bot,
  host,
}: {
  readonly bot: number;
  readonly host: number;
}): string {
  if (host === 0) return "run by the bot";
  if (bot === 0) return "run by the host";
  return `${bot} run by the bot, ${host} by the host`;
}

function notRunWords(notRun: readonly SandboxSetupCheck[]): string {
  const names = listWords(notRun.map(({ name }) => name));
  const reason = notRun.length === 1 ? notRun[0].detail : null;
  return `${notRun.length} not run: ${names}${reason ? `, ${reason}` : ""}`;
}

function checksSummary(version: SandboxSetupVersion): string {
  const { content } = version;
  const { checks } = content.card;
  if (checks.length === 0) return "None";
  const failing = sandboxSetupFailingChecks(content);
  const notRun = sandboxSetupChecksNotRun(content);
  const counts = sandboxSetupCheckCounts(
    checks.filter((check) => !notRun.includes(check)),
  );
  if (isPast(version))
    return [
      ...counts.map(({ outcome, count }) => `${count} ${outcome}`),
      ...(notRun.length === 0 ? [] : [`${notRun.length} not run`]),
    ].join(" · ");
  const fixed = checks.filter(
    ({ outcome, earlierFailure }) => outcome === "passed" && earlierFailure,
  ).length;
  const runners = checks.every(({ outcome }) => outcome === "passed")
    ? sandboxSetupCheckRunners(checks)
    : null;
  return [
    ...counts.map(({ outcome, count }) => {
      if (outcome === "failed")
        return `${count} failing: ${listWords(failing.map(({ name }) => name))}`;
      return outcome === "passed" && fixed > 0
        ? `${count} passed (${fixed} after a fix)`
        : `${count} ${outcome}`;
    }),
    ...(notRun.length === 0 ? [] : [notRunWords(notRun)]),
    ...(runners === null ? [] : [runnersWords(runners)]),
  ].join(" · ");
}

const opensToOutput = ({ command, output }: SandboxSetupCheck) =>
  Boolean(command) || Boolean(output);

function whoRanThem(checks: readonly SandboxSetupCheck[]): string | null {
  const ran = checks.filter((check) => !isSandboxSetupCheckNotRun(check));
  const runners = sandboxSetupCheckRunners(ran);
  if (runners === null || ran.length === 0) return null;
  const { bot, host } = runners;
  const these = ran.length === checks.length ? "these" : "the rest";
  return [
    bot === 0
      ? `The host ran ${these}.`
      : `The bot ran ${these} and reported the results.`,
    bot > 0 && host > 0 ? 'The host ran the ones tagged "host".' : null,
    checks.every(opensToOutput)
      ? "Each opens to its command and output."
      : null,
  ]
    .filter((part) => part !== null)
    .join(" ");
}

function Checks({ version }: { version: SandboxSetupVersion }) {
  const { checks } = version.content.card;
  if (checks.length === 0)
    return (
      <Group title="Checks">
        <Row label="None" />
      </Group>
    );
  const failing = sandboxSetupFailingChecks(version.content);
  const others = checks.filter(({ outcome }) => outcome !== "failed");
  const past = isPast(version);
  return (
    <Group title="Checks" footer={whoRanThem(checks)}>
      {[
        ...failing,
        ...others.filter((check) => !isPlainSandboxSetupCheck(check)),
        ...others.filter(isPlainSandboxSetupCheck),
      ].map((check, index) => (
        // Two checks may share a name.
        <Check key={`${index} ${check.name}`} check={check} past={past} />
      ))}
    </Group>
  );
}

function Check({ check, past }: { check: SandboxSetupCheck; past: boolean }) {
  const [open, setOpen] = useState(false);
  const { name, outcome, detail, ranBy, earlierFailure, command, output } =
    check;
  const notRun = isSandboxSetupCheckNotRun(check);
  const notes = [
    earlierFailure
      ? `${outcome === "passed" ? "Failed, then passed after a fix. " : ""}${earlierFailure}`
      : null,
    detail,
  ].filter(Boolean);
  return (
    <Row
      label={name}
      detail={
        <View style={styles.check}>
          <Standing
            tone={
              past || notRun
                ? "quiet"
                : outcome === "passed"
                  ? "success"
                  : outcome === "failed"
                    ? "destructive"
                    : "quiet"
            }
            state={notRun ? "Not run" : sentenceCase(outcome)}
            about={ranBy === "host" && !notRun ? "host" : null}
          />
          {notes.length > 0 && <Notes>{notes.join("\n")}</Notes>}
          {open && command ? <Printed label="Command" text={command} /> : null}
          {open && output ? <Printed label="Output" text={output} /> : null}
        </View>
      }
      chevron={false}
      onPress={opensToOutput(check) ? () => setOpen(!open) : undefined}
    />
  );
}

function Notes({ children }: { children: string }) {
  const { colors } = useAppearance();
  return (
    <Text style={[styles.notes, { color: colors.muted }]}>{children}</Text>
  );
}

function Printed({ label, text }: { label: string; text: string }) {
  const { colors } = useAppearance();
  return (
    <View style={styles.printed}>
      <Text style={[styles.notes, { color: colors.muted }]}>{label}</Text>
      <Text
        selectable
        style={[
          styles.code,
          { color: colors.text, backgroundColor: colors.surface },
        ]}
      >
        {text}
      </Text>
    </View>
  );
}

type Against = "saved" | "previous";

/** The script against the one it was written from, or the last version's. */
function useScriptChange(version: SandboxSetupVersion, against: Against) {
  const [{ ignoreWhitespace }] = useDiffPreferences();
  const { previousScript, baseScript, os } = version;
  const before = (against === "previous" ? previousScript : baseScript) ?? "";
  const after = version.content.script;
  return useMemo(() => {
    if (before === after)
      return { changed: false, patch: "", additions: 0, deletions: 0 };
    const patch = buildSnapshotUnifiedPatch({
      filePath: sandboxSetupScriptFile(os),
      beforeContent: before,
      afterContent: after,
      ignoreWhitespace,
    });
    const rows = parsePatch(patch);
    return {
      changed: true,
      patch,
      additions: rows.filter(({ kind }) => kind === "add").length,
      deletions: rows.filter(({ kind }) => kind === "delete").length,
    };
  }, [before, after, os, ignoreWhitespace]);
}

function openChange(
  navigator: Navigator,
  { os }: SandboxSetupVersion,
  patch: string,
) {
  const path = sandboxSetupScriptFile(os);
  navigator.push({
    title: path,
    render: () => (
      <PatchScreen
        path={path}
        load={() => Promise.resolve({ patch, truncated: false })}
      />
    ),
  });
}

function Counts({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  const { colors } = useAppearance();
  return (
    <Text style={styles.notes}>
      <Text style={{ color: colors.success }}>{`+${additions}`}</Text>
      <Text style={{ color: colors.error }}>{` −${deletions}`}</Text>
    </Text>
  );
}

function Script({ version }: { version: SandboxSetupVersion }) {
  const navigator = useNavigator();
  const [chosen, setChosen] = useState<Against>("saved");
  const against = version.previousScript === undefined ? "saved" : chosen;
  const change = useScriptChange(version, against);
  const previous = sandboxSetupVersionName(
    version.previousVersion?.versionNumber,
  );
  const label = (choice: Against) => {
    if (choice === "previous") return `Since ${previous ?? "previous version"}`;
    if (version.baseScript === null) return "Whole script";
    return version.state === "approved"
      ? "Since previous setup"
      : "Since saved setup";
  };
  return (
    <View style={{ gap: 12 }}>
      <Group title="Script">
        <Row
          label={sandboxSetupScriptFile(version.os)}
          detail={change.changed ? <Counts {...change} /> : "No changes"}
          onPress={
            change.changed
              ? () => openChange(navigator, version, change.patch)
              : undefined
          }
        />
      </Group>
      {version.previousScript !== undefined && (
        <Segments
          label="Compare with"
          options={["saved", "previous"]}
          value={against}
          display={label}
          onChange={setChosen}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  check: { gap: 4 },
  notes: { fontSize: 13, lineHeight: 18 },
  printed: { gap: 4, paddingTop: 6 },
  code: {
    fontFamily: MONO,
    fontSize: 12,
    lineHeight: 17,
    padding: 10,
    borderRadius: 10,
    borderCurve: "continuous",
    overflow: "hidden",
  },
});
