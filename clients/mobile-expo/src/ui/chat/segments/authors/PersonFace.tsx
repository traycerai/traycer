import { Image } from "expo-image";
import { StyleSheet, View } from "react-native";
import { computeInitials } from "@/lib/auth/compute-initials";
import { resolveProfileAccentColor } from "@/lib/providers/profile-accent-color";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { AppText } from "../../../parts";

export const FACE = 24;

export interface Person {
  /** Their colour comes from this, or from the name when it is not known. */
  readonly userId: string | null;
  readonly name: string;
  readonly picture: string | null;
}

/** Whoever wrote this message, which already says what they are called. */
export function writerPerson(message: ChatMessage, name: string): Person {
  const author = message.slackMessage?.author;
  return author === undefined
    ? {
        userId: message.senderUserId ?? null,
        name,
        picture: message.senderAvatarUrl ?? null,
      }
    : {
        userId: author.traycerUserId ?? author.slackUserId,
        name,
        picture: null,
      };
}

/** A person's picture, or their initials on their own colour. */
export function PersonFace({ person }: { person: Person }) {
  const { userId, name, picture } = person;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.face,
        { backgroundColor: resolveProfileAccentColor(userId ?? name, null) },
      ]}
    >
      <AppText
        kind="caption"
        weight="600"
        allowFontScaling={false}
        style={styles.initials}
      >
        {computeInitials(name, "")}
      </AppText>
      {picture !== null && (
        <Image
          source={{ uri: picture, width: FACE, height: FACE }}
          cachePolicy="memory-disk"
          style={StyleSheet.absoluteFill}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  face: {
    width: FACE,
    height: FACE,
    borderRadius: FACE / 2,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  initials: { color: "#0a0a0a", fontSize: 10, lineHeight: 13 },
});
