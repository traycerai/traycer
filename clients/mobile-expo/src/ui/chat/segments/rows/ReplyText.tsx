import { memo, useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { findAssistantImageResolution } from "@/lib/images/assistant-image-resolution";
import type {
  AssistantMarkdownImageContext,
  MessageSegment,
} from "@/stores/composer/chat-store";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import { Markdown, MarkdownHostProvider } from "../../Markdown";
import { useMarkdownHost, type MarkdownHost } from "../../markdown/host";
import { ChatImage } from "../ChatImage";
import { useTranscript } from "../context";
import { hasPicture } from "../items";

interface Props {
  readonly segment: MessageSegment;
  readonly text: string;
  readonly streaming: boolean;
  readonly tone: "plain" | "received";
}

/** An agent's text. Its pictures may be files only its computer holds. */
export const ReplyText = memo(function ReplyText(props: Props) {
  const { segment, text } = props;
  const images =
    segment.kind === "text" ? segment.assistantImageContext : undefined;
  return images === undefined || !hasPicture(text) ? (
    <Markdown text={text} streaming={props.streaming} tone={props.tone} />
  ) : (
    <WithPictures {...props} images={images} />
  );
});

function WithPictures({
  text,
  streaming,
  tone,
  images,
}: Props & { images: AssistantMarkdownImageContext }) {
  const host = useMarkdownHost();
  const known = useMemo<MarkdownHost>(
    () => ({
      ...host,
      renderPicture: ({ src, alt }) => {
        const shown = images.deduplicatedTargetsBySource.get(src);
        if (shown !== undefined)
          return <ShownElsewhere name={alt} blockId={shown.toolBlockId} />;
        const found = findAssistantImageResolution(
          images.resolutions,
          src,
          ({ entry }) => entry,
        );
        if (found?.entry.state === "resolved")
          return (
            <ChatImage
              hash={found.entry.attachmentHash}
              uri={null}
              name={alt || "Picture"}
              fit="natural"
              style={styles.picture}
            />
          );
        if (found !== null)
          return <NotShown reason={reasons[found.entry.state]} />;
        return /^(https?|data):/i.test(src) ? undefined : (
          <NotShown reason={streaming ? "Loading picture…" : reasons.blocked} />
        );
      },
    }),
    [host, images, streaming],
  );
  return (
    <MarkdownHostProvider value={known}>
      <Markdown text={text} streaming={streaming} tone={tone} />
    </MarkdownHostProvider>
  );
}

const reasons = {
  blocked: "Couldn’t display this picture.",
  "consent-required": "Couldn’t display this picture.",
  oversized: "This picture is too large to show here.",
  "not-found": "This picture is no longer available.",
} as const;

function NotShown({ reason }: { reason: string }) {
  return (
    <AppText kind="footnote" tone="muted">
      {reason}
    </AppText>
  );
}

/** A tool already drew this picture in the chat. */
function ShownElsewhere({ name, blockId }: { name: string; blockId: string }) {
  const { colors } = useAppearance();
  const { goTo } = useTranscript();
  return (
    <View style={styles.start}>
      <Pressable
        accessibilityRole="button"
        hitSlop={6}
        onPress={() => goTo({ kind: "block", blockId })}
        style={({ pressed }) => [
          styles.chip,
          { backgroundColor: colors.fill },
          pressed && styles.pressed,
        ]}
      >
        <Symbol name="photo" size={14} color={colors.muted} />
        <AppText kind="footnote" tone="muted" numberOfLines={1}>
          {name || "Generated picture"}
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  picture: { width: "100%" },
  start: { flexDirection: "row" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "100%",
    borderRadius: 14,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  pressed: { opacity: 0.6 },
});
