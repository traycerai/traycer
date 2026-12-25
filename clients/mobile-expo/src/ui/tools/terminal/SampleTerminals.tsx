import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Alert, FlatList } from "react-native";
import type { ComputerClient } from "../../../client";
import { ContextMenu, EmptyState, Row } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { PanelSwipeRow } from "../PanelSwipeRow";
import { sampleShells, type SampleShell } from "../sample";
import { SampleTerminal } from "../SampleTerminal";

/** The sample workspace's terminals. They run nothing. */
export function SampleTerminals({ computer }: { computer: ComputerClient }) {
  const navigator = useNavigator();
  const [rows, setRows] = useState(sampleShells);
  const open = (terminal: SampleShell) =>
    navigator.pushRoot({
      title: terminal.title,
      render: () => <SampleTerminal terminal={terminal} />,
    });
  const close = (row: SampleShell) => ({
    title: "Close",
    symbol: "xmark" as const,
    destructive: true,
    onPress: () => setRows((all) => all.filter((item) => item !== row)),
  });
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.id}
      contentInsetAdjustmentBehavior="automatic"
      ListHeaderComponent={
        <Row
          symbol="plus"
          title="New terminal"
          tone="accent"
          onPress={() => {
            const terminal = {
              id: globalThis.crypto.randomUUID(),
              title: computer.name,
              cwd: "~",
            };
            setRows((all) => [...all, terminal]);
            open(terminal);
          }}
        />
      }
      ListEmptyComponent={
        <EmptyState symbol="terminal" title="No terminals yet." />
      }
      renderItem={({ item: row }) => (
        <PanelSwipeRow trailing={[close(row)]}>
          <ContextMenu
            items={[
              {
                title: "Rename",
                symbol: "pencil",
                onPress: () =>
                  Alert.prompt(
                    "Rename terminal",
                    undefined,
                    (text) => {
                      const title = text.trim();
                      if (title)
                        setRows((all) =>
                          all.map((item) =>
                            item.id === row.id ? { ...item, title } : item,
                          ),
                        );
                    },
                    "plain-text",
                    row.title,
                  ),
              },
              {
                title: "Copy ID",
                symbol: "doc.on.doc",
                onPress: () => void Clipboard.setStringAsync(row.id),
              },
              { title: "", inline: true, children: [close(row)] },
            ]}
          >
            <Row
              symbol="terminal"
              title={row.title}
              onPress={() => open(row)}
            />
          </ContextMenu>
        </PanelSwipeRow>
      )}
    />
  );
}
