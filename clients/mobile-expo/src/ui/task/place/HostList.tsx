import { useMemo, type ReactNode } from "react";
import { FlatList, StyleSheet } from "react-native";
import {
  hostChoice,
  type HostChoice,
} from "@/components/settings/host-scope/host-choice-model";
import { hostChoiceConsequence } from "@/components/settings/host-scope/host-choice-consequence";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { common } from "../../appearance";
import { AppText, EmptyState } from "../../shell/controls";
import { Row, SkeletonRows } from "../../shell/rows";

/** A computer as somewhere a chat can go. */
export function transferChoice(host: HostScopeOption): HostChoice {
  return hostChoice(host, {
    inTask: false,
    disabled: false,
    immediate: true,
    consequence: hostChoiceConsequence(host, "transfer"),
    mode: "transfer",
  });
}

/** Computers to choose from. A sleeping sandbox says what waking it costs. */
export function HostList({
  hosts,
  choiceOf,
  selected,
  heading,
  note,
  loading,
  failed,
  retry,
  empty,
  first,
  aside,
  onPick,
}: {
  hosts: readonly HostScopeOption[];
  /** What a row says of its computer. Stable between renders. */
  choiceOf: (host: HostScopeOption) => HostChoice;
  selected: string | null;
  heading: string;
  /** Stands under the list. */
  note: string | null;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  empty: string;
  /** Stands over the computers, as a choice that is not one of them. */
  first: ReactNode;
  /** What stands at the end of a row that is not the selected one, or null. */
  aside: ((host: HostScopeOption) => ReactNode) | null;
  onPick: (host: HostScopeOption, choice: HostChoice) => void;
}) {
  const choices = useMemo(
    () => hosts.map((host) => ({ host, choice: choiceOf(host) })),
    [hosts, choiceOf],
  );
  return (
    <FlatList
      style={common.fill}
      contentInsetAdjustmentBehavior="automatic"
      data={choices}
      keyExtractor={({ host }) => host.hostId}
      windowSize={3}
      ListHeaderComponent={
        <>
          <AppText kind="subhead" tone="muted" style={styles.words}>
            {heading}
          </AppText>
          {first}
        </>
      }
      ListEmptyComponent={
        loading ? (
          <SkeletonRows count={3} />
        ) : failed ? (
          <EmptyState
            symbol="exclamationmark.triangle"
            title="Couldn’t load your computers"
            action={{ label: "Try again", onPress: retry }}
          />
        ) : (
          <EmptyState symbol="desktopcomputer" title={empty} />
        )
      }
      ListFooterComponent={
        note === null || choices.length === 0 ? undefined : (
          <AppText kind="footnote" tone="muted" style={styles.words}>
            {note}
          </AppText>
        )
      }
      renderItem={({ item }) => (
        <HostRow
          choice={item.choice}
          selected={item.host.hostId === selected}
          aside={aside?.(item.host)}
          onPress={() => onPick(item.host, item.choice)}
        />
      )}
    />
  );
}

function HostRow({
  choice,
  selected,
  aside,
  onPress,
}: {
  choice: HostChoice;
  selected: boolean;
  aside: ReactNode;
  onPress: () => void;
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
      trailing={selected ? "check" : aside}
      disabled={choice.disabled}
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({
  words: { paddingHorizontal: 20, paddingVertical: 12 },
});
