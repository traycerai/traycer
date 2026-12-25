import { useCallback, useEffect, useState } from "react";
import { ScrollView } from "react-native";
import type { Computer } from "../../client";
import { EmptyState } from "./controls";
import { Group, Row, SkeletonRows } from "./rows";

/** Picks the computer the app works through. */
export function Computers({
  read,
  currentId,
  choose,
}: {
  read: () => Promise<readonly Computer[]>;
  currentId: string | null;
  choose: (computer: Computer) => void;
}) {
  const [rows, setRows] = useState<readonly Computer[] | null>(null);
  const [failed, fail] = useState(false);
  const load = useCallback(() => {
    let active = true;
    fail(false);
    read().then(
      (list) => {
        if (active) setRows(list);
      },
      () => {
        if (active) fail(true);
      },
    );
    return () => {
      active = false;
    };
  }, [read]);
  useEffect(load, [load]);
  if (failed)
    return (
      <EmptyState
        symbol="wifi.slash"
        title="Couldn’t load your hosts"
        action={{ label: "Try again", onPress: load }}
      />
    );
  if (!rows) return <SkeletonRows count={3} />;
  if (!rows.length)
    return <EmptyState symbol="desktopcomputer" title="No host connected" />;
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic">
      <Group>
        {rows.map((item) => {
          const current = item.hostId === currentId;
          return (
            <Row
              key={item.hostId}
              title={item.name}
              subtitle={item.connectable ? undefined : "Offline"}
              symbol="desktopcomputer"
              trailing={current ? "check" : undefined}
              disabled={!item.connectable && !current}
              onPress={() => choose(item)}
            />
          );
        })}
      </Group>
    </ScrollView>
  );
}
