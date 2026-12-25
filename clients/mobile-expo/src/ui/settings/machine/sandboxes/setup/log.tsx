import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  View,
  type ListRenderItem,
} from "react-native";
import type { SandboxSetupBuildLogPage } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useAppearance } from "../../../../appearance";
import { MONO } from "../../../../resources/files/CodeView";
import { useCodeSize } from "../../../../resources/files/preferences";
import { Group, Note, Row, useListProps } from "../../../controls";
import { useBar } from "../../../../shell/bar";
import type { Navigator } from "../../../../shell/navigator";
import { SetupFailed } from "./parts";
import type { SetupStore } from "./store";

const TITLE = "Build log";

export function openLog(
  navigator: Navigator,
  store: SetupStore,
  buildId: string,
) {
  navigator.push({
    title: TITLE,
    render: () => <LogScreen store={store} buildId={buildId} />,
  });
}

/** A build's log from its end, with the earlier output a page at a time. */
function LogScreen({ store, buildId }: { store: SetupStore; buildId: string }) {
  const { colors } = useAppearance();
  const list = useListProps();
  const size = useCodeSize();
  // Newest first, as the service hands them out.
  const [pages, setPages] = useState<readonly SandboxSetupBuildLogPage[]>([]);
  const [state, setState] = useState<"reading" | "idle">("reading");
  const [error, setError] = useState<unknown>(null);
  const reads = useRef(0);
  const scroll = useRef<FlatList<string>>(null);
  // The end stays in view until the person scrolls or asks for earlier output.
  const following = useRef(true);

  const read = (kept: readonly SandboxSetupBuildLogPage[]) => {
    reads.current += 1;
    const turn = reads.current;
    following.current = kept.length === 0;
    setState("reading");
    setError(null);
    void store.readLog(buildId, kept.at(-1)?.before ?? null).then(
      (page) => {
        if (turn !== reads.current) return;
        setPages([...kept, page]);
        setState("idle");
      },
      (thrown: unknown) => {
        if (turn !== reads.current) return;
        setError(thrown);
        setState("idle");
      },
    );
  };
  const first = useRef(() => read([]));
  useEffect(() => {
    first.current();
    return () => {
      reads.current += 1;
    };
  }, []);

  const reading = state === "reading";
  useBar({
    title: TITLE,
    right: [
      {
        label: "Refresh",
        symbol: "arrow.clockwise",
        disabled: reading,
        onPress: () => read([]),
      },
    ],
  });
  const lines = useMemo(() => {
    // A page can end in the middle of a line.
    const text = pages
      .toReversed()
      .map((page) => page.text)
      .join("");
    return text === "" ? [] : text.replace(/\r?\n$/u, "").split(/\r?\n/u);
  }, [pages]);
  const detail = pages[0]?.detail ?? null;
  const code = {
    color: colors.text,
    fontFamily: MONO,
    fontSize: size,
    lineHeight: size * 1.5,
  };
  const line: ListRenderItem<string> = ({ item }) => (
    <Text selectable style={code}>
      {item === "" ? " " : item}
    </Text>
  );
  const earlier = pages.at(-1)?.before ?? null;
  return (
    <FlatList
      {...list}
      ref={scroll}
      contentContainerStyle={styles.content}
      data={lines}
      extraData={[colors.text, size]}
      // Earlier output goes in above, so a line keeps its place from the end.
      keyExtractor={(_line, index) => String(lines.length - index)}
      renderItem={line}
      maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
      onScrollBeginDrag={() => {
        following.current = false;
      }}
      onContentSizeChange={() => {
        if (following.current) scroll.current?.scrollToEnd({ animated: false });
      }}
      ListHeaderComponent={
        <View style={styles.above}>
          {error !== null && (
            <SetupFailed
              error={error}
              retrying={reading}
              onRetry={() => read(pages)}
            />
          )}
          {reading && pages.length === 0 ? (
            <ActivityIndicator color={colors.muted} />
          ) : (
            earlier !== null && (
              <Group>
                <Row
                  label="Show earlier output"
                  symbol="arrow.up"
                  chevron={false}
                  busy={reading}
                  onPress={() => read(pages)}
                />
              </Group>
            )
          )}
          {!reading && pages.length > 0 && lines.length === 0 && (
            <Note>No output yet.</Note>
          )}
        </View>
      }
      ListFooterComponent={
        detail === null || detail === "" ? undefined : (
          <Text selectable style={[code, styles.below]}>
            {detail}
          </Text>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  above: { gap: 16, paddingBottom: 16 },
  below: { paddingTop: 16 },
});
