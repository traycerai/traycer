import { memo, type ReactNode } from "react";
import {
  Alert,
  Clipboard,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Feather from "@expo/vector-icons/Feather";
import { useAppearance } from "../appearance";
import { blocks, inline, type Run } from "./parse-markdown";

function codeText(source: string, language: string, dark: boolean) {
  if (
    source.length > 6000 ||
    !/^(js|ts|tsx|jsx|typescript|javascript|json|swift|java|kotlin|py|python|go|rust)$/i.test(
      language,
    )
  )
    return source;
  const pattern =
    /(\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:return|const|let|func|function|if|else|for|while|class|import|from|export|await|async|def|public|var|true|false|null|nil|new|type|interface|struct|guard|try|catch|throw)\b|\b\d+(?:\.\d+)?\b)/g;
  const palette = dark
    ? ["#a1a1aa", "#99d8bd", "#ffbf80", "#cab2ff"]
    : ["#666973", "#12674b", "#a3421d", "#7036ad"];
  return source.split(pattern).map((token, i) => {
    if (i % 2 === 0) return token;
    const role = /^(?:#|\/\/)/.test(token)
      ? 0
      : /^["']/.test(token)
        ? 1
        : /^\d/.test(token)
          ? 2
          : 3;
    return (
      <Text key={i} style={{ color: palette[role] }}>
        {token}
      </Text>
    );
  });
}
const mono = Platform.OS === "ios" ? "Menlo" : "monospace";

function open(url: string) {
  Alert.alert("Open link?", url, [
    { text: "Cancel", style: "cancel" },
    {
      text: "Open",
      onPress: () => {
        void Linking.openURL(url).catch(() =>
          Alert.alert("Couldn’t open link."),
        );
      },
    },
  ]);
}

export const Markdown = memo(function Markdown({
  text,
  selectable,
}: {
  text: string;
  selectable?: boolean;
}) {
  const { colors, dark } = useAppearance();
  function rich(line: string) {
    return renderRuns(inline(line));
  }
  function renderRuns(runs: Run[]): ReactNode {
    return runs.map((run, i) => {
      switch (run.kind) {
        case "text":
          return run.text;
        case "code":
          return (
            <Text
              key={i}
              style={{
                fontFamily: mono,
                fontSize: 14,
                backgroundColor: colors.sent,
                color: dark ? "#d3c0ff" : "#653da0",
              }}
            >
              {run.text}
            </Text>
          );
        case "bold":
          return (
            <Text key={i} style={{ fontWeight: "600" }}>
              {run.children ? renderRuns(run.children) : run.text}
            </Text>
          );
        case "italic":
          return (
            <Text key={i} style={{ fontStyle: "italic" }}>
              {run.children ? renderRuns(run.children) : run.text}
            </Text>
          );
        case "strike":
          return (
            <Text key={i} style={{ textDecorationLine: "line-through" }}>
              {run.children ? renderRuns(run.children) : run.text}
            </Text>
          );
        case "link":
          return (
            <Text
              key={i}
              accessibilityRole="link"
              onPress={() => open(run.url)}
              style={{
                color: dark ? "#8cbfff" : "#235faa",
                textDecorationLine: "underline",
              }}
            >
              {run.text}
            </Text>
          );
      }
    });
  }
  const body = [styles.body, { color: colors.text }];
  const edge = { borderColor: colors.border };
  const content = blocks(text);
  return (
    <View style={styles.content}>
      {content.map((block, i) => {
        switch (block.kind) {
          case "rule":
            return <View key={i} style={[edge, { borderTopWidth: 1 }]} />;
          case "code":
            return (
              <View
                key={i}
                style={[
                  styles.frame,
                  edge,
                  { backgroundColor: colors.surface },
                ]}
              >
                <View style={styles.bar}>
                  <Text
                    numberOfLines={1}
                    style={{ color: colors.muted, flex: 1, fontSize: 12 }}
                  >
                    {block.language || "Code"}
                  </Text>
                  <Pressable
                    accessibilityLabel="Copy code"
                    accessibilityRole="button"
                    hitSlop={8}
                    onPress={() => Clipboard.setString(block.text)}
                  >
                    <Feather name="copy" size={15} color={colors.muted} />
                  </Pressable>
                </View>
                <ScrollView
                  horizontal
                  nestedScrollEnabled
                  style={{ flexGrow: 0 }}
                >
                  <Text
                    selectable={selectable ?? true}
                    style={{
                      fontFamily: mono,
                      fontSize: 13,
                      lineHeight: 20,
                      padding: 12,
                      paddingTop: 0,
                      color: colors.text,
                    }}
                  >
                    {codeText(block.text, block.language, dark)}
                  </Text>
                </ScrollView>
              </View>
            );
          case "table":
            return (
              <ScrollView
                horizontal
                nestedScrollEnabled
                key={i}
                style={[styles.frame, edge, { flexGrow: 0 }]}
              >
                <View>
                  {block.rows.map((row, j) => (
                    <View
                      key={j}
                      style={{
                        flexDirection: "row",
                        backgroundColor: j === 0 ? colors.surface : undefined,
                      }}
                    >
                      {row.map((cell, k) => (
                        <Text
                          selectable={selectable ?? true}
                          key={k}
                          style={[
                            styles.cell,
                            edge,
                            {
                              color: colors.text,
                              fontWeight: j === 0 ? "600" : "400",
                            },
                          ]}
                        >
                          {rich(cell)}
                        </Text>
                      ))}
                    </View>
                  ))}
                </View>
              </ScrollView>
            );
          case "item":
            return (
              <View
                key={i}
                style={{
                  flexDirection: "row",
                  marginTop: content[i - 1]?.kind === "item" ? -5 : 0,
                  paddingLeft: block.indent * 16 + 2,
                  gap: 8,
                }}
              >
                <Text
                  style={[
                    styles.body,
                    {
                      color: colors.muted,
                      minWidth: 15,
                      fontVariant: ["tabular-nums"],
                    },
                  ]}
                >
                  {block.prefix}
                </Text>
                <Text
                  selectable={selectable ?? true}
                  style={[...body, { flexShrink: 1 }]}
                >
                  {rich(block.text)}
                </Text>
              </View>
            );
          case "heading":
            return (
              <Text
                key={i}
                selectable={selectable ?? true}
                accessibilityRole="header"
                style={[
                  ...body,
                  {
                    marginTop: i ? 6 : 0,
                    fontSize: Math.max(17, 24 - block.depth * 2),
                    fontWeight: "600",
                    letterSpacing: -0.4,
                    lineHeight: 26,
                  },
                ]}
              >
                {rich(block.text)}
              </Text>
            );
          case "quote":
            return (
              <View
                key={i}
                style={[edge, { borderLeftWidth: 2, paddingLeft: 12 }]}
              >
                <Text
                  selectable={selectable ?? true}
                  style={[...body, { fontStyle: "italic" }]}
                >
                  {rich(block.text)}
                </Text>
              </View>
            );
          case "paragraph":
            return (
              <Text key={i} selectable={selectable ?? true} style={body}>
                {rich(block.text)}
              </Text>
            );
        }
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  content: { gap: 10 },
  body: { fontSize: 17, lineHeight: 22, letterSpacing: -0.32 },
  frame: {
    maxWidth: "100%",
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 40,
    paddingHorizontal: 12,
  },
  cell: {
    width: 136,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 10,
    fontSize: 14,
    lineHeight: 20,
  },
});
