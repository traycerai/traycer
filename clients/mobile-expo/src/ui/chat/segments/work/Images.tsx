import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import type { ImageGenerationResult } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  genericToolImageCaption,
  imageResultFileName,
  recordedImageAspectRatio,
} from "@/components/chat/segments/image-result-presentation";
import type { ToolSegment } from "@/stores/composer/chat-store";
import { useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import { PictureSet } from "../../pictures/set";
import { ChatImage } from "../ChatImage";
import { Breathing, Line, Output, Prose, type State } from "./parts";
import { toolState } from "./state";
import { useOpen } from "./store";

function nameOf(image: ImageGenerationResult, caption: string): string {
  return imageResultFileName(image) ?? caption;
}

function Picture({
  image,
  caption,
  aspectRatio,
}: {
  image: ImageGenerationResult;
  caption: string;
  aspectRatio: number;
}) {
  return (
    <ChatImage
      hash={image.attachmentHash}
      uri={null}
      name={nameOf(image, caption)}
      fit="contain"
      style={[styles.frame, { aspectRatio }]}
    />
  );
}

/** The pictures a call returned, such as a screenshot. */
export function ToolImages({
  images,
}: {
  images: readonly ImageGenerationResult[];
}) {
  const set = useMemo(
    () =>
      images.map((image, index) => ({
        name: nameOf(image, genericToolImageCaption(image, index)),
        image: true,
        hash: image.attachmentHash,
      })),
    [images],
  );
  return (
    <PictureSet value={set}>
      <View style={styles.gallery}>
        {images.map((image, index) => (
          <Picture
            key={`${image.attachmentHash}-${index}`}
            image={image}
            caption={genericToolImageCaption(image, index)}
            aspectRatio={recordedImageAspectRatio(image) ?? 4 / 3}
          />
        ))}
      </View>
    </PictureSet>
  );
}

/** A picture the agent asked an image model for. */
export function GeneratedImage({ segment }: { segment: ToolSegment }) {
  const { colors } = useAppearance();
  const { imageResults, inputDetail, inputSummary, error } = segment;
  const fields = inputDetail?.kind === "fields" ? inputDetail.entries : [];
  const prompt =
    fields.find((entry) => entry.key === "prompt")?.value ?? inputSummary ?? "";
  const asked = ratioOf(
    fields.find((entry) =>
      ["aspect_ratio", "aspectRatio", "size"].includes(entry.key),
    )?.value,
  );
  if (imageResults.length > 0)
    return (
      <View style={styles.generated}>
        {imageResults.map((image, index) => (
          <View key={`${image.attachmentHash}-${index}`} style={styles.item}>
            <Picture
              image={image}
              caption={image.alt ?? image.revisedPrompt ?? "Generated image"}
              aspectRatio={recordedImageAspectRatio(image) ?? asked}
            />
            <Prompt text={image.revisedPrompt ?? prompt} />
          </View>
        ))}
      </View>
    );
  const state = toolState(segment);
  if (state !== "running")
    return (
      <MissingImage
        id={segment.id}
        state={state}
        prompt={prompt}
        error={error}
      />
    );
  return (
    <View style={styles.item}>
      <View
        style={[
          styles.frame,
          styles.center,
          { aspectRatio: asked, backgroundColor: colors.surface },
        ]}
      >
        <Breathing active>
          <AppText kind="footnote" tone="muted">
            Generating image…
          </AppText>
        </Breathing>
      </View>
      <Prompt text={prompt} />
    </View>
  );
}

/** An image that never came, as a line of the log. */
function MissingImage({
  id,
  state,
  prompt,
  error,
}: {
  id: string;
  state: State;
  prompt: string;
  error: string | null;
}) {
  const [open, toggle] = useOpen(id);
  return (
    <Line
      symbol="photo"
      title="Image"
      detail={prompt}
      state={state ?? "failed"}
      open={open}
      onPress={toggle}
    >
      {prompt === "" ? null : <Prose title="Prompt" text={prompt} />}
      {state === "stopped" || state === "superseded" ? null : (
        <Output
          label="Error"
          text={error ?? "Couldn’t generate the image"}
          failed
          truncated={false}
        />
      )}
    </Line>
  );
}

function Prompt({ text }: { text: string }) {
  if (text === "") return null;
  return (
    <AppText kind="footnote" tone="muted" numberOfLines={3}>
      {text}
    </AppText>
  );
}

function ratioOf(value: string | undefined): number {
  const match = /^(\d+(?:\.\d+)?)\s*(?::|x|×)\s*(\d+(?:\.\d+)?)$/i.exec(
    value?.trim() ?? "",
  );
  const ratio = match === null ? 1 : Number(match[1]) / Number(match[2]);
  return Number.isFinite(ratio) && ratio > 0
    ? Math.min(4, Math.max(0.25, ratio))
    : 1;
}

const styles = StyleSheet.create({
  gallery: { gap: 8, paddingLeft: 25, paddingBottom: 8 },
  generated: { gap: 12 },
  item: { gap: 6, paddingVertical: 6 },
  frame: {
    width: "100%",
    maxHeight: 340,
    borderRadius: 12,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  center: {
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    padding: 12,
  },
});
