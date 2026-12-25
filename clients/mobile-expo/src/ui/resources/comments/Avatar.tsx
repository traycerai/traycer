import { Image } from "expo-image";
import { StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText } from "../../parts";
import type { Person } from "./people";

const SIZE = 26;

export function Avatar({ person }: { person: Person }) {
  const { colors } = useAppearance();
  return (
    <View
      accessible={false}
      style={[styles.face, { backgroundColor: colors.fill }]}
    >
      <AppText
        kind="caption"
        tone="muted"
        weight="600"
        allowFontScaling={false}
      >
        {person.name.slice(0, 1).toUpperCase()}
      </AppText>
      {person.avatarUrl !== null && (
        <Image
          source={{ uri: person.avatarUrl, width: SIZE, height: SIZE }}
          cachePolicy="memory-disk"
          style={StyleSheet.absoluteFill}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  face: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
});
