import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { appendArtifactMentionToDraft } from "@/components/chat/quote/append-artifact-quote-to-draft";
import type { ToolSegment } from "@/stores/composer/chat-store";
import type { Remote } from "../../../../live/directory/rpc";
import { AppText, IconButton } from "../../../parts";
import {
  InlineArtifactControls,
  InlineArtifactPage,
  useInlineArtifact,
} from "../../../resources/artifacts/InlineArtifact";
import { useTranscript, useTranscriptState } from "../context";
import { useCardColors } from "./kit";

type Visual = NonNullable<ToolSegment["artifact"]>;

/** A visual the agent showed in its reply, with the page itself under its name. */
export function VisualRow({ visual }: { visual: Visual }) {
  const { remote } = useTranscript().computer;
  return remote === null ? (
    <Frame
      visual={visual}
      controls={<Controls visual={visual}>{null}</Controls>}
      page={null}
    />
  ) : (
    <LiveVisual visual={visual} remote={remote} />
  );
}

function LiveVisual({ visual, remote }: { visual: Visual; remote: Remote }) {
  const { taskId } = useTranscript();
  const inline = useInlineArtifact({
    remote,
    task: { id: taskId, title: "" },
    stamp: visual,
  });
  const { records } = inline;
  const deleted =
    records !== null &&
    records.synced &&
    !records.artifacts.some(({ id }) => id === visual.artifactId);
  return (
    <Frame
      visual={visual}
      controls={
        deleted ? null : (
          <Controls visual={visual}>
            <InlineArtifactControls inline={inline} />
          </Controls>
        )
      }
      page={<InlineArtifactPage inline={inline} />}
    />
  );
}

function Frame({
  visual,
  controls,
  page,
}: {
  visual: Visual;
  controls: ReactNode;
  page: ReactNode;
}) {
  const colors = useCardColors();
  return (
    <View style={[styles.card, { backgroundColor: colors.fill }]}>
      <AppText
        kind="subhead"
        weight="600"
        numberOfLines={2}
        style={styles.title}
      >
        {visual.title}
      </AppText>
      {page}
      {controls}
    </View>
  );
}

function Controls({
  visual: { artifactId, title },
  children,
}: {
  visual: Visual;
  /** What the page on show adds. */
  children: ReactNode;
}) {
  const { chat, openArtifact, taskId } = useTranscript();
  const { canAct } = useTranscriptState();
  return (
    <View style={styles.controls}>
      {children}
      {canAct ? (
        <IconButton
          symbol="text.quote"
          label="Quote in chat"
          onPress={() =>
            appendArtifactMentionToDraft(
              { epicId: taskId, chatId: chat.id },
              {
                epicId: taskId,
                artifactId,
                artifactKind: "html",
                artifactTitle: title,
                artifactStatus: null,
              },
            )
          }
        />
      ) : null}
      <IconButton
        symbol="arrow.up.left.and.arrow.down.right"
        label="Open artifact"
        onPress={() => openArtifact(artifactId)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    borderRadius: 21,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  title: { paddingHorizontal: 14, paddingVertical: 12 },
  controls: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: 4,
  },
});
