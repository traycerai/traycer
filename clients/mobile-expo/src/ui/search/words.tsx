import { StyleSheet, Text } from "react-native";
import type { ChatSearchRange } from "@traycer/protocol/host/chat-search/schemas";
import { highlightSegments } from "@/lib/chat-search/chat-search-results";
import { useAppearance } from "../appearance";

/** Text with its matches marked. Goes inside an `AppText`. */
export function Marked({
  text,
  ranges,
}: {
  text: string;
  ranges: readonly ChatSearchRange[];
}) {
  const { dark } = useAppearance();
  return highlightSegments(text, ranges).map((part) =>
    part.highlighted ? (
      <Text key={part.start} style={dark ? styles.dark : styles.light}>
        {part.text}
      </Text>
    ) : (
      part.text
    ),
  );
}

const styles = StyleSheet.create({
  light: { backgroundColor: "#ffe58a", color: "#171717", fontWeight: "600" },
  dark: { backgroundColor: "#6b5310", color: "#fff6d6", fontWeight: "600" },
});
