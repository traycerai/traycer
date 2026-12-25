import type { ResourcesListLocalServersResponse } from "@traycer/protocol/host/resources/subscribe";
import { useEffect, useState } from "react";
import { FlatList, StyleSheet } from "react-native";
import { whileForeground } from "../../../live/directory/foreground";
import { call, type Remote } from "../../../live/directory/rpc";
import { useAppearance } from "../../appearance";
import { AppText, Row } from "../../parts";

/** The reference's cadence: a computer has no push for its open ports. */
const REFRESH_MS = 3_000;

type Servers = ResourcesListLocalServersResponse["servers"];
interface Reading {
  readonly servers: Servers;
  readonly status: "pending" | "read" | "failed";
}

function useLocalServers(
  remote: Remote,
  taskId: string,
  active: boolean,
): Reading {
  const [reading, setReading] = useState<Reading>({
    servers: [],
    status: "pending",
  });
  useEffect(() => {
    if (!active) return;
    const lifetime = new AbortController();
    let asking = false;
    const ask = () => {
      if (asking) return;
      asking = true;
      void call(
        remote,
        "resources.listLocalServers",
        { scope: { kind: "epic", epicId: taskId } },
        lifetime.signal,
      )
        .then(
          ({ servers }) => setReading({ servers, status: "read" }),
          () => {
            if (!lifetime.signal.aborted)
              setReading({ servers: [], status: "failed" });
          },
        )
        .finally(() => {
          asking = false;
        });
    };
    ask();
    const stop = whileForeground(ask, REFRESH_MS);
    return () => {
      stop();
      lifetime.abort();
    };
  }, [remote, taskId, active]);
  return reading;
}

/** What a blank tab shows: the servers running on its computer. */
export function StartPage({
  remote,
  computerName,
  taskId,
  active,
  onOpen,
}: {
  remote: Remote;
  computerName: string;
  taskId: string;
  active: boolean;
  onOpen: (url: string) => void;
}) {
  const { colors } = useAppearance();
  const { servers, status } = useLocalServers(remote, taskId, active);
  return (
    <FlatList
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}
      data={servers}
      keyExtractor={(server) => String(server.port)}
      ListHeaderComponent={
        <AppText
          kind="headline"
          accessibilityRole="header"
          style={styles.heading}
        >
          Local servers on {computerName}
        </AppText>
      }
      ListEmptyComponent={
        <AppText kind="subhead" tone="muted" style={styles.empty}>
          {status === "pending"
            ? "Looking for local servers…"
            : status === "failed"
              ? "Unable to find local servers. Search or enter a website address below."
              : "No local servers detected. Start one in this task or enter a URL below."}
        </AppText>
      }
      renderItem={({ item }) => (
        <Row
          symbol="macwindow"
          title={item.processName}
          subtitle={`localhost:${item.port}`}
          trailing="chevron"
          onPress={() => onOpen(`http://localhost:${item.port}`)}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  heading: { paddingHorizontal: 16, paddingTop: 20, paddingBottom: 6 },
  empty: { paddingHorizontal: 16, paddingVertical: 8 },
});
