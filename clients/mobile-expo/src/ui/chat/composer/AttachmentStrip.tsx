import { Image } from "expo-image";
import type { SFSymbol } from "expo-symbols";
import {
  memo,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  FILE_ATTACHMENT_NODE_TYPE,
  fileAttachmentAttrsOf,
  fileAttachmentFamily,
  type FileAttachmentFamily,
  isPendingFileAttachmentAttrs,
} from "@/lib/composer/file-attachments";
import type { ComputerClient } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, haptic, Symbol } from "../../parts";
import { Sheet } from "../../shell/sheet";
import { removeAttachment } from "./attach";
import type { Field } from "./field";
import { type PictureHome, pictureHome } from "./draft-port";
import { imageUri } from "./uploads";

type Remote = NonNullable<ComputerClient["remote"]>;

const SIZE = 60;

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** What the message carries besides its words, over the message field. */
export function AttachmentStrip({
  field,
  remote,
  lost,
}: {
  field: Field;
  /** Null while files wait on the phone for their computer. */
  remote: Remote | null;
  /** Files whose upload this phone can no longer finish. */
  lost: ReadonlySet<string>;
}) {
  const nodes = useSyncExternalStore(
    field.subscribe,
    () => field.read().attachments,
  );
  const home = useMemo(() => pictureHome(field.key), [field]);
  const [viewed, view] = useState<{ uri: string; name: string } | null>(null);
  if (!nodes.length) return null;
  const images = nodes.filter(
    (node) => node.type !== FILE_ATTACHMENT_NODE_TYPE,
  );
  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        contentContainerStyle={styles.strip}
      >
        {nodes.map((node, index) => {
          const id = text(node.attrs?.id) ?? String(index);
          const remove = () => {
            haptic("selection");
            removeAttachment(field, id);
          };
          return node.type === FILE_ATTACHMENT_NODE_TYPE ? (
            <FileChip
              key={id}
              node={node}
              uploading={
                remote !== null && isPendingFileAttachmentAttrs(node.attrs)
              }
              lost={lost.has(id)}
              onRemove={remove}
            />
          ) : (
            <Thumbnail
              key={id}
              node={node}
              name={`Image ${images.indexOf(node) + 1}`}
              remote={remote}
              home={home}
              onView={view}
              onRemove={remove}
            />
          );
        })}
      </ScrollView>
      {viewed !== null && (
        <Sheet title={viewed.name} detents="full" onClose={() => view(null)}>
          <Viewer uri={viewed.uri} name={viewed.name} />
        </Sheet>
      )}
    </>
  );
}

/** Where the picture can be drawn from. Undefined while it is looked for. */
function useSource(
  node: JsonContent,
  remote: Remote | null,
  home: PictureHome | null,
): string | null | undefined {
  const inline = text(node.attrs?.b64content);
  const hash = text(node.attrs?.hash);
  const [found, find] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (inline !== null || hash === null) return;
    let active = true;
    const answer = (uri: string | null) => {
      if (active) find(uri);
    };
    void imageUri(remote, hash, home).then(answer, () => answer(null));
    return () => {
      active = false;
    };
  }, [inline, hash, remote, home]);
  if (inline !== null)
    return inline.startsWith("data:")
      ? inline
      : `data:${text(node.attrs?.mimeType) ?? "image/png"};base64,${inline}`;
  return hash === null ? null : found;
}

const Thumbnail = memo(
  function Thumbnail({
    node,
    name,
    remote,
    home,
    onView,
    onRemove,
  }: {
    node: JsonContent;
    name: string;
    remote: Remote | null;
    home: PictureHome | null;
    onView: (picture: { uri: string; name: string }) => void;
    onRemove: () => void;
  }) {
    const { colors } = useAppearance();
    const uri = useSource(node, remote, home);
    return (
      <View>
        <Pressable
          accessibilityRole="imagebutton"
          accessibilityLabel={name}
          disabled={!uri}
          onPress={() => uri && onView({ uri, name })}
          style={[styles.thumbnail, { backgroundColor: colors.fill }]}
        >
          {uri === undefined ? (
            <ActivityIndicator size="small" color={colors.muted} />
          ) : uri === null ? (
            <Symbol
              name="exclamationmark.triangle"
              size={18}
              color={colors.error}
            />
          ) : (
            <Image
              source={uri}
              contentFit="cover"
              recyclingKey={uri}
              style={StyleSheet.absoluteFill}
            />
          )}
        </Pressable>
        <Remove name={name} onPress={onRemove} />
      </View>
    );
  },
  (before, after) =>
    before.node === after.node &&
    before.name === after.name &&
    before.remote === after.remote,
);

const FAMILY_SYMBOLS: Readonly<Record<FileAttachmentFamily, SFSymbol>> = {
  archive: "doc.zipper",
  audio: "waveform",
  pdf: "doc.richtext",
  video: "film",
  other: "doc",
};

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const FileChip = memo(
  function FileChip({
    node,
    uploading,
    lost,
    onRemove,
  }: {
    node: JsonContent;
    uploading: boolean;
    lost: boolean;
    onRemove: () => void;
  }) {
    const { colors } = useAppearance();
    const attrs = fileAttachmentAttrsOf(node.attrs);
    const name = attrs?.fileName ?? "File";
    const state = lost
      ? "Not uploaded. Remove it and attach it again."
      : uploading
        ? "Uploading…"
        : sizeText(attrs?.size ?? 0);
    return (
      <View>
        <View
          accessible
          accessibilityLabel={`${name}, ${state}`}
          style={[styles.file, { backgroundColor: colors.fill }]}
        >
          {uploading && !lost ? (
            <ActivityIndicator size="small" color={colors.muted} />
          ) : (
            <Symbol
              name={
                lost
                  ? "exclamationmark.triangle"
                  : FAMILY_SYMBOLS[
                      fileAttachmentFamily(attrs?.mediaType ?? "", name)
                    ]
              }
              size={20}
              color={lost ? colors.error : colors.muted}
            />
          )}
          <View style={styles.words}>
            <AppText
              kind="footnote"
              weight="500"
              numberOfLines={1}
              ellipsizeMode="middle"
            >
              {name}
            </AppText>
            <AppText
              kind="caption"
              tone={lost ? "error" : "muted"}
              numberOfLines={lost ? 2 : 1}
            >
              {state}
            </AppText>
          </View>
        </View>
        <Remove name={name} onPress={onRemove} />
      </View>
    );
  },
  (before, after) =>
    before.node === after.node &&
    before.uploading === after.uploading &&
    before.lost === after.lost,
);

function Remove({ name, onPress }: { name: string; onPress: () => void }) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Remove ${name}`}
      hitSlop={10}
      onPress={onPress}
      style={[
        styles.remove,
        { backgroundColor: colors.text, borderColor: colors.card },
      ]}
    >
      <Symbol name="xmark" size={8} weight="bold" color={colors.background} />
    </Pressable>
  );
}

function Viewer({ uri, name }: { uri: string; name: string }) {
  const { width, height } = useWindowDimensions();
  return (
    <ScrollView
      centerContent
      maximumZoomScale={5}
      minimumZoomScale={1}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
    >
      <Image
        accessibilityLabel={name}
        source={uri}
        contentFit="contain"
        style={{ width, height: height * 0.75 }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  strip: { gap: 10, paddingHorizontal: 14, paddingTop: 14, paddingBottom: 2 },
  thumbnail: {
    width: SIZE,
    height: SIZE,
    borderRadius: 14,
    borderCurve: "continuous",
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  file: {
    height: SIZE,
    maxWidth: 220,
    borderRadius: 14,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingLeft: 12,
    paddingRight: 16,
  },
  words: { flexShrink: 1 },
  remove: {
    position: "absolute",
    top: -7,
    right: -7,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
