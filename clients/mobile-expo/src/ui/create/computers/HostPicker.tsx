import {
  memo,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { SectionList, StyleSheet } from "react-native";
import {
  hostChoice,
  type HostChoice,
} from "@/components/settings/host-scope/host-choice-model";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  groupHostOptions,
  isHostOptionSelectable,
  isSleepingSandboxPick,
} from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import {
  AppText,
  EmptyState,
  Group,
  haptic,
  Row,
  SkeletonRows,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { NewSandbox, type SandboxChoice } from "../../tools/sandbox";
import { useHosts } from "./placement";

export interface HostPickerProps {
  computer: ComputerClient;
  /** The computer in use now. It stays listed even when it is offline. */
  selected: string | null;
  /** Computers the task already runs on, listed first. */
  inTask: ReadonlySet<string>;
  /**
   * What a pick of a sleeping sandbox does, as "Sending the draft wakes this
   * sandbox." Null when the caller cannot wake one: it is listed and off.
   */
  wakes: string | null;
  onPick: (hostId: string) => void;
}

type Line = Pick<
  HostChoice,
  | "hostId"
  | "name"
  | "kind"
  | "detail"
  | "consequence"
  | "sleeping"
  | "disabled"
  | "inTask"
>;

interface Section {
  readonly title: string;
  readonly data: readonly Line[];
}

/** Chooses a computer or sandbox. A whole screen: push it, or present it as a sheet. */
export function HostPicker(props: HostPickerProps) {
  return <HostList {...props} first={null} />;
}

/** The same list, which can also choose a sandbox that does not exist yet. */
export function HostOrNewPicker({
  chosen,
  onChoose,
  ...props
}: HostPickerProps & {
  /** The new sandbox chosen before, or null. */
  chosen: SandboxChoice | null;
  onChoose: (choice: SandboxChoice) => void;
}) {
  const navigator = useNavigator();
  const active = useScreenActive();
  // The form steps back to this list, which is then done as well.
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (done && active) navigator.back();
  }, [done, active, navigator]);
  const { computer } = props;
  return (
    <HostList
      {...props}
      selected={chosen === null ? props.selected : null}
      first={
        computer.accountReads === undefined ? null : (
          <Group>
            <Row
              title="New sandbox"
              subtitle="A computer in the cloud, billed by the hour while awake"
              symbol="plus"
              trailing={chosen === null ? "chevron" : "check"}
              onPress={() =>
                navigator.push({
                  title: "New sandbox",
                  render: () => (
                    <NewSandbox
                      computer={computer}
                      chosen={chosen}
                      onChoose={(choice) => {
                        onChoose(choice);
                        setDone(true);
                      }}
                    />
                  ),
                })
              }
            />
          </Group>
        )
      }
    />
  );
}

function HostList({
  computer,
  selected,
  inTask,
  wakes,
  onPick,
  first,
}: HostPickerProps & { first: ReactElement | null }) {
  const navigator = useNavigator();
  const directory = useHosts(computer);
  const [query, setQuery] = useState("");
  const refresh = useCallback(() => {
    if (computer.accountReads !== undefined && computer.remote !== null)
      void hostDirectory(computer).refresh();
  }, [computer]);
  useEffect(refresh, [refresh]);
  useBar({
    title: "Computer",
    right: [
      {
        label: "Refresh",
        symbol: "arrow.clockwise",
        onPress: refresh,
      },
    ],
    search:
      directory.hosts.length > 4
        ? { placeholder: "Search computers and sandboxes", onChange: setQuery }
        : undefined,
  });

  const sample = computer.addSample === undefined ? null : computer.name;
  const sections = useMemo(() => {
    if (sample !== null) return sampleSections(sample);
    const groups = groupHostOptions(directory.hosts, false, selected);
    const words = query.trim().toLocaleLowerCase();
    const choices = (hosts: readonly HostScopeOption[]) =>
      hosts
        .map((host) => {
          const sleeping = isSleepingSandboxPick(host);
          return hostChoice(host, {
            inTask: inTask.has(host.hostId),
            disabled:
              !isHostOptionSelectable(
                host,
                "pin",
                AVAILABLE_HOST_ROW_SURFACE_STATE,
              ) ||
              (sleeping && wakes === null),
            immediate: false,
            consequence: sleeping ? wakes : null,
          });
        })
        .filter((choice) =>
          `${choice.name} ${choice.detail ?? ""}`
            .toLocaleLowerCase()
            .includes(words),
        )
        .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const all: Section[] = [
      { title: "Your computers", data: choices(groups.personal) },
      ...groups.teams.map((team) => ({
        title: team.teamName,
        data: choices([
          ...team.computers,
          ...team.sandboxes,
          ...team.agentSandboxes,
        ]),
      })),
      { title: "Sandboxes", data: choices(groups.sandboxes) },
      { title: "Agent sandboxes", data: choices(groups.agentSandboxes) },
    ];
    const here = all.flatMap((section) =>
      section.data.filter((choice) => choice.inTask),
    );
    return [
      { title: "In this task", data: here },
      ...all.map((section) => ({
        ...section,
        data: section.data.filter((choice) => !choice.inTask),
      })),
    ].filter((section) => section.data.length > 0);
  }, [sample, directory.hosts, selected, query, inTask, wakes]);

  const renderItem = useCallback(
    ({ item }: { item: Line }) => (
      <HostLine
        choice={item}
        selected={sample !== null || item.hostId === selected}
        onPick={(hostId) => {
          haptic("selection");
          if (sample === null) onPick(hostId);
          navigator.back();
        }}
      />
    ),
    [sample, selected, onPick, navigator],
  );
  return (
    <SectionList
      sections={sections}
      keyExtractor={(choice) => choice.hostId}
      renderItem={renderItem}
      renderSectionHeader={({ section }) => (
        <AppText
          kind="footnote"
          tone="muted"
          accessibilityRole="header"
          style={styles.title}
        >
          {section.title}
        </AppText>
      )}
      stickySectionHeadersEnabled={false}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      ListHeaderComponent={first ?? undefined}
      ListEmptyComponent={
        directory.status === "loading" ? (
          <SkeletonRows count={4} />
        ) : directory.status === "failed" ? (
          <EmptyState
            symbol="exclamationmark.triangle"
            title="Couldn't load your hosts"
            action={{ label: "Try again", onPress: refresh }}
          />
        ) : (
          <EmptyState
            symbol="desktopcomputer"
            title={query.trim() ? "No hosts match." : "No available hosts."}
          />
        )
      }
      ListFooterComponent={
        directory.status === "ready" && directory.sandboxes === "failed" ? (
          <AppText kind="footnote" tone="muted" style={styles.title}>
            Some hosts may be missing
          </AppText>
        ) : undefined
      }
    />
  );
}

/** The sample workspace has one computer, which no directory lists. */
function sampleSections(name: string): readonly Section[] {
  const choice: Line = {
    hostId: "sample",
    name,
    kind: "computer",
    detail: null,
    consequence: null,
    disabled: false,
    inTask: false,
  };
  return [{ title: "Your computers", data: [choice] }];
}

/** Ready first, then the ones a pick can still use, then the rest. */
function rank(choice: HostChoice): number {
  return choice.ready ? 0 : choice.disabled ? 2 : 1;
}

const HostLine = memo(function HostLine({
  choice,
  selected,
  onPick,
}: {
  choice: Line;
  selected: boolean;
  onPick: (hostId: string) => void;
}) {
  return (
    <Row
      title={choice.name}
      subtitle={choice.consequence ?? choice.detail ?? undefined}
      symbol={
        choice.kind === "computer"
          ? "desktopcomputer"
          : choice.sleeping
            ? "moon.zzz"
            : "cloud"
      }
      trailing={selected ? "check" : undefined}
      disabled={choice.disabled}
      onPress={() => onPick(choice.hostId)}
    />
  );
});

const styles = StyleSheet.create({
  title: { paddingHorizontal: 32, paddingTop: 16, paddingBottom: 6 },
});
