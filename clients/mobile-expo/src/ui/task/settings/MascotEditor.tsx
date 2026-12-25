import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import {
  chatMascot,
  chatMascotColor,
  MASCOT_ACCESSORIES,
  MASCOT_COLOR_LINE_UP,
  MASCOT_EYEWEAR,
  MASCOT_SHAPES,
  rolledChatAppearance,
} from "@/lib/task-bots/mascot-mark";
import { useAppearance } from "../../appearance";
import { useBar } from "../../shell/bar";
import { AppText, haptic, PrimaryButton } from "../../shell/controls";
import { Face } from "../Face";

interface Tile {
  readonly name: string;
  readonly selected: boolean;
  readonly look: ChatAppearance;
}

export function MascotEditor({
  chatId,
  initial,
  onChange,
}: {
  chatId: string;
  initial: ChatAppearance;
  onChange: (look: ChatAppearance) => void;
}) {
  const [look, setLook] = useState(initial);
  const drawn = chatMascot(chatId, look);
  const color = chatMascotColor(chatId, look);
  function pick(next: ChatAppearance) {
    haptic("selection");
    setLook(next);
    onChange(next);
  }
  useBar({
    title: "Customize mascot",
    right: [
      {
        label: "Reset",
        onPress: () =>
          pick({
            mark: null,
            color: null,
            eyewear: null,
            accessory: null,
            createdColor: look.createdColor ?? null,
          }),
      },
    ],
  });
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      <View style={styles.preview}>
        <Face chatId={chatId} appearance={look} size={64} />
        <PrimaryButton
          kind="secondary"
          label="Random"
          symbol="dice"
          onPress={() => pick(rolledChatAppearance(chatId, look, Math.random))}
        />
      </View>
      <Tiles
        label="Face"
        chatId={chatId}
        pick={pick}
        tiles={MASCOT_SHAPES.map((shape) => ({
          name: shape,
          selected: drawn.shape === shape,
          look: { ...look, mark: { kind: "mascot", shape } },
        }))}
      />
      <Tiles
        label="Colour"
        chatId={chatId}
        pick={pick}
        tiles={MASCOT_COLOR_LINE_UP.map(({ name, hex }) => ({
          name,
          selected: color === hex,
          look: { ...look, color: hex },
        }))}
      />
      <Tiles
        label="Eyes"
        chatId={chatId}
        pick={pick}
        tiles={MASCOT_EYEWEAR.map((eyewear) => ({
          name: eyewear,
          selected: drawn.eyewear === eyewear,
          look: { ...look, eyewear },
        }))}
      />
      <Tiles
        label="On top"
        chatId={chatId}
        pick={pick}
        tiles={MASCOT_ACCESSORIES.map((accessory) => ({
          name: accessory,
          selected: drawn.accessory === accessory,
          look: { ...look, accessory },
        }))}
      />
    </ScrollView>
  );
}

function Tiles({
  label,
  chatId,
  tiles,
  pick,
}: {
  label: string;
  chatId: string;
  tiles: readonly Tile[];
  pick: (look: ChatAppearance) => void;
}) {
  const { colors } = useAppearance();
  return (
    <View style={styles.part}>
      <AppText kind="footnote" tone="muted" accessibilityRole="header">
        {label}
      </AppText>
      <View style={styles.tiles}>
        {tiles.map((tile) => (
          <Pressable
            key={tile.name}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${tile.name}`}
            accessibilityState={{ selected: tile.selected }}
            onPress={() => pick(tile.look)}
            style={({ pressed }) => [
              styles.tile,
              {
                backgroundColor: colors.row,
                borderColor: tile.selected ? colors.accent : "transparent",
              },
              pressed && styles.down,
            ]}
          >
            <Face chatId={chatId} appearance={tile.look} size={32} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 24 },
  preview: { alignItems: "center", gap: 16 },
  part: { gap: 8 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: {
    width: 52,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: 2,
  },
  down: { opacity: 0.6 },
});
