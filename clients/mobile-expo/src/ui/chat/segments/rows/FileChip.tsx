import type { JsonContent } from "@traycer/protocol/common/registry";
import type { FileAttachmentAttrs } from "@traycer/protocol/common/file-attachment";
import { File } from "expo-file-system";
import type { SFSymbol } from "expo-symbols";
import { memo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import {
  fileAttachmentAttrsOf,
  fileAttachmentFamily,
  type FileAttachmentFamily,
} from "@/lib/composer/file-attachments";
import { stringValue } from "@/lib/composer/tiptap-json-content";
import { formatByteSize } from "@/lib/format-byte-size";
import { AppText, Symbol, toast } from "../../../parts";
import { quickLook, shareFile } from "../../../resources/files/share";
import { chatFile } from "../../files";
import { useTranscript } from "../context";

const SYMBOLS: Readonly<Record<FileAttachmentFamily, SFSymbol>> = {
  archive: "doc.zipper",
  audio: "waveform",
  pdf: "doc.richtext",
  video: "film",
  other: "doc",
};

/** Opens in Apple's viewer, or offers it to other apps when that can't. */
async function openFile(uri: string, name: string) {
  if (await new File(uri).canPreview()) await quickLook(uri, name);
  else await shareFile(uri);
}

type Doing = "open" | "save";

/** A file the person attached. A tap opens it, and the button saves it. */
export const FileChip = memo(function FileChip({
  node,
  color,
}: {
  /** A `fileAttachment` or an `externalUnavailableAttachment`. */
  node: JsonContent;
  color: string;
}) {
  const { computer, taskId, chat } = useTranscript();
  const { remote } = computer;
  const [doing, setDoing] = useState<Doing | null>(null);
  const [gone, setGone] = useState(false);
  const attrs = fileAttachmentAttrsOf(node.attrs);
  const name =
    attrs?.fileName ?? (stringValue(node.attrs?.fileName)?.trim() || "File");
  const missing = gone || node.type === "externalUnavailableAttachment";
  // A computer without the method never stored a file.
  const readable =
    !missing &&
    attrs !== null &&
    remote !== null &&
    remote.unaryVersion("epic.readChatFile") !== null;
  const size = attrs === null ? null : formatByteSize(attrs.size);

  async function run(next: Doing, file: FileAttachmentAttrs) {
    if (doing !== null || remote === null) return;
    setDoing(next);
    try {
      const uri = await chatFile({
        remote,
        taskId,
        chatId: chat.id,
        attrs: file,
      });
      if (uri === null) setGone(true);
      else if (next === "open") await openFile(uri, name);
      else await shareFile(uri);
    } catch {
      if (!remote.signal.aborted)
        toast({ message: "Couldn’t download this file.", tone: "error" });
    } finally {
      setDoing(null);
    }
  }

  const note = missing ? "File unavailable" : size;
  const words = (
    <>
      {doing === "open" ? (
        <ActivityIndicator size="small" color={color} style={styles.icon} />
      ) : (
        <View style={styles.icon}>
          <Symbol
            name={
              missing
                ? "exclamationmark.triangle"
                : SYMBOLS[fileAttachmentFamily(attrs?.mediaType ?? "", name)]
            }
            size={20}
            color={color}
          />
        </View>
      )}
      <View style={styles.words}>
        <AppText
          kind="subhead"
          weight="500"
          numberOfLines={1}
          ellipsizeMode="middle"
          style={[{ color }, missing && styles.struck]}
        >
          {name}
        </AppText>
        {note !== null && (
          <AppText kind="caption" style={[{ color }, styles.quiet]}>
            {note}
          </AppText>
        )}
      </View>
    </>
  );
  if (!readable)
    return (
      <View
        accessible
        accessibilityLabel={note === null ? name : `${name}, ${note}`}
        style={styles.row}
      >
        {words}
      </View>
    );
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${size}`}
        accessibilityHint="Opens the file"
        accessibilityState={{ busy: doing === "open" }}
        onPress={() => void run("open", attrs)}
        style={({ pressed }) => [styles.open, pressed && styles.pressed]}
      >
        {words}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Save or share ${name}`}
        accessibilityState={{ busy: doing === "save" }}
        onPress={() => void run("save", attrs)}
        style={({ pressed }) => [styles.save, pressed && styles.pressed]}
      >
        {doing === "save" ? (
          <ActivityIndicator size="small" color={color} />
        ) : (
          <Symbol name="square.and.arrow.up" size={17} color={color} />
        )}
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", minHeight: 44 },
  open: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minHeight: 44,
  },
  icon: { width: 24, marginRight: 10, alignItems: "center" },
  words: { flexShrink: 1, gap: 1 },
  quiet: { opacity: 0.7 },
  struck: { textDecorationLine: "line-through" },
  save: {
    width: 44,
    height: 44,
    marginRight: -10,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { opacity: 0.55 },
});
