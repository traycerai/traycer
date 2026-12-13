import { memo } from "react";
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
import { blocks, inline } from "./parse-markdown";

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

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const { colors, dark } = useAppearance();
  function rich(line: string) {
    return inline(line).map((run, i) => {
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
              }}
            >
              {run.text}
            </Text>
          );
        case "bold":
          return (
            <Text key={i} style={{ fontWeight: "700" }}>
              {run.text}
            </Text>
          );
        case "italic":
          return (
            <Text key={i} style={{ fontStyle: "italic" }}>
              {run.text}
            </Text>
          );
        case "strike":
          return (
            <Text key={i} style={{ textDecorationLine: "line-through" }}>
              {run.text}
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
  return (
    <View style={styles.content}>
      {blocks(text).map((block, i) => {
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
                    {block.language}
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
                <ScrollView horizontal nestedScrollEnabled>
                  <Text
                    selectable
                    style={{
                      fontFamily: mono,
                      fontSize: 13,
                      lineHeight: 20,
                      padding: 12,
                      paddingTop: 0,
                      color: colors.text,
                    }}
                  >
                    {block.text}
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
                style={[styles.frame, edge]}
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
                          selectable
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
                  paddingLeft: block.indent * 15 + 4,
                  gap: 8,
                }}
              >
                <Text style={[styles.body, { color: colors.muted }]}>
                  {block.prefix}
                </Text>
                <Text selectable style={[...body, { flexShrink: 1 }]}>
                  {rich(block.text)}
                </Text>
              </View>
            );
          case "heading":
            return (
              <Text
                key={i}
                selectable
                accessibilityRole="header"
                style={[
                  ...body,
                  {
                    fontSize: Math.max(16, 24 - block.depth * 2),
                    fontWeight: "700",
                    lineHeight: 28,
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
                style={[edge, { borderLeftWidth: 4, paddingLeft: 12 }]}
              >
                <Text selectable style={[...body, { fontStyle: "italic" }]}>
                  {rich(block.text)}
                </Text>
              </View>
            );
          case "paragraph":
            return (
              <Text key={i} selectable style={body}>
                {rich(block.text)}
              </Text>
            );
        }
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  content: { gap: 10, flexShrink: 1, maxWidth: "100%" },
  body: { fontSize: 16, lineHeight: 24 },
  frame: {
    maxWidth: "100%",
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 36,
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
