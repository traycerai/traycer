import Feather from "@expo/vector-icons/Feather";
import { memo } from "react";
import { View } from "react-native";
import type { Chat } from "../client";
import { useAppearance } from "./appearance";
import {
  chatMascot,
  mascotFills,
  MASCOT_AT_REST,
} from "../../../gui-app/src/lib/task-bots/mascot-mark";
export const Mascot = memo(function Mascot({ chat }: { chat: Chat }) {
  const { colors } = useAppearance();
  if (chat.kind === "worker")
    return <Feather name="cpu" size={18} color={colors.muted} />;
  const face = mascotFills(
    chatMascot(chat.threadOf ?? chat.id, chat.appearance ?? null),
    MASCOT_AT_REST,
  );
  const unit = 20 / face.length;
  return (
    <View accessible={false} style={{ height: 20, width: 20 }}>
      {face.map((row, i) => (
        <View key={i} style={{ flexDirection: "row" }}>
          {row.map((fill, x) => (
            <View
              key={x}
              style={{
                width: unit,
                height: unit,
                backgroundColor: fill ?? "transparent",
              }}
            />
          ))}
        </View>
      ))}
    </View>
  );
});
