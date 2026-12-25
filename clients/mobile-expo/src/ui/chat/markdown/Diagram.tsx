import { Image } from "expo-image";
import { memo, use, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useAppearance } from "../../appearance";
import { copyText, shareFile } from "../../resources/files/share";
import { NavigatorContext } from "../../shell/navigator";
import { Card } from "./Card";
import { CodeBlock } from "./Code";
import { DiagramScreen } from "./diagram/DiagramScreen";
import { useDrawing, type Drawing } from "./diagram/engine";
import type { DiagramColors } from "./diagram/page/protocol";
import type { Look } from "./look";

const PADDING = 12;
const TALLEST = 440;
/** A drawing much wider than the phone scrolls rather than shrink past this. */
const SMALLEST = 0.3;

function useDiagramColors(): DiagramColors {
  const { colors, dark } = useAppearance();
  return useMemo(
    () => ({
      dark,
      background: colors.card,
      text: colors.text,
      node: dark ? "#2c2c2e" : "#f5f6f8",
      group: dark ? "#222224" : "#fafafa",
      border: dark ? "#4d4d52" : "#c9ced6",
      line: colors.muted,
    }),
    [colors, dark],
  );
}

export const Diagram = memo(function Diagram({
  source,
  open,
  look,
  selectable,
}: {
  source: string;
  open: boolean;
  look: Look;
  selectable: boolean;
}) {
  const colors = useDiagramColors();
  const { state, lost } = useDrawing(open ? null : source, colors);
  const navigator = use(NavigatorContext);
  if (state.status === "failed" || state.status === "unavailable")
    return (
      <View style={styles.failed}>
        <CodeBlock
          code={source}
          language="mermaid"
          streaming={false}
          look={look}
          selectable={selectable}
        />
        {state.status === "failed" && (
          <Text style={[styles.reason, { color: look.muted }]}>
            {"Couldn’t draw this diagram. " + state.reason.split("\n", 1)[0]}
          </Text>
        )}
      </View>
    );
  const copy = {
    title: "Copy Source",
    symbol: "square.on.square",
    onPress: () => void copyText(source, "Copied"),
  } as const;
  if (state.status === "drawing")
    return (
      <Card title="Diagram" look={look} items={[copy]}>
        <View
          accessible
          accessibilityLabel="Drawing a diagram"
          style={[styles.waiting, { backgroundColor: colors.background }]}
        >
          <ActivityIndicator color={look.muted} />
        </View>
      </Card>
    );
  const { drawing } = state;
  const show = () =>
    navigator?.push({
      title: "Diagram",
      render: () => <DiagramScreen drawing={drawing} source={source} />,
    });
  return (
    <Card
      title="Diagram"
      look={look}
      items={[
        {
          title: "Open",
          symbol: "arrow.up.left.and.arrow.down.right",
          onPress: show,
        },
        {
          title: "Share Image…",
          symbol: "square.and.arrow.up",
          onPress: () => void shareFile(drawing.uri),
        },
        copy,
      ]}
    >
      <Preview
        drawing={drawing}
        background={colors.background}
        onPress={show}
        onLost={lost}
      />
    </Card>
  );
});

let lastWidth = 0;

function Preview({
  drawing,
  background,
  onPress,
  onLost,
}: {
  drawing: Drawing;
  background: string;
  onPress: () => void;
  onLost: () => void;
}) {
  const window = useWindowDimensions();
  const [width, setWidth] = useState(lastWidth || window.width - 40);
  const room = width - PADDING * 2;
  const fit = Math.min(1, room / drawing.width, TALLEST / drawing.height);
  const scale = Math.max(fit, Math.min(SMALLEST, TALLEST / drawing.height));
  const size = {
    width: Math.round(drawing.width * scale),
    height: Math.max(1, Math.round(drawing.height * scale)),
  };
  const picture = (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel="Diagram"
      onPress={onPress}
      style={styles.picture}
    >
      <Image
        source={{ uri: drawing.uri }}
        contentFit="contain"
        recyclingKey={drawing.uri}
        cachePolicy="memory"
        onError={onLost}
        style={size}
      />
    </Pressable>
  );
  return (
    <View
      style={{ backgroundColor: background }}
      onLayout={({ nativeEvent }) => {
        lastWidth = nativeEvent.layout.width;
        setWidth(lastWidth);
      }}
    >
      {size.width > room + 1 ? (
        <ScrollView
          horizontal
          directionalLockEnabled
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
        >
          {picture}
        </ScrollView>
      ) : (
        picture
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  waiting: { height: 200, alignItems: "center", justifyContent: "center" },
  picture: { padding: PADDING, alignItems: "center" },
  failed: { width: "100%", gap: 6 },
  reason: { fontSize: 13, lineHeight: 18 },
});
