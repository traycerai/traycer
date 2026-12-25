import { memo } from "react";
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";
import {
  chatMascot,
  drawMascotMark,
  MASCOT_AT_REST,
  type MascotMarkSize,
} from "@/lib/task-bots/mascot-mark";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";

/** A bot's mascot as one native drawing. */
export const Face = memo(function Face({
  chatId,
  appearance,
  size,
}: {
  chatId: string;
  appearance: ChatAppearance | null;
  size: MascotMarkSize;
}) {
  const { viewBox, layers } = drawMascotMark(
    chatMascot(chatId, appearance),
    size,
    MASCOT_AT_REST,
  );
  return (
    <View accessible={false} style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={viewBox}>
        {layers.map(({ fill, path }) => (
          <Path key={fill} d={path} fill={fill} />
        ))}
      </Svg>
    </View>
  );
});
