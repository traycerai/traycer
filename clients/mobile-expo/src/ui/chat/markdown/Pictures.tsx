import { Image } from "expo-image";
import { memo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AddressedPicture, Viewer } from "../pictures/Viewer";
import { useMarkdownHost } from "./host";
import { openable } from "./links";
import type { Look } from "./look";
import type { Picture } from "./types";

const DATA = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml)[;,]/i;
const TALLEST = 360;

/** Sizes seen before, so a picture that returns takes its space at once. */
const sizes = new Map<string, { width: number; height: number }>();
/** A picture written into the text is too long to hold on to as a key. */
function sizeKey(src: string): string {
  return src.length < 600
    ? src
    : src.slice(0, 200) + src.length + src.slice(-200);
}
function remember(src: string, width: number, height: number) {
  if (sizes.size > 300) sizes.clear();
  sizes.set(sizeKey(src), { width, height });
}

function One({
  picture,
  look,
  small,
}: {
  picture: Picture;
  look: Look;
  small: boolean;
}) {
  const host = useMarkdownHost();
  const [size, setSize] = useState(() =>
    picture.width && picture.height
      ? { width: picture.width, height: picture.height }
      : sizes.get(sizeKey(picture.src)),
  );
  const [failed, setFailed] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const shown = /^https:/i.test(picture.src) || DATA.test(picture.src);
  if (failed || !shown)
    return (
      <Text style={[styles.missing, { color: look.muted }]}>
        {picture.alt
          ? `Couldn’t show “${picture.alt}”.`
          : "Couldn’t show this image."}
      </Text>
    );
  const { openPicture } = host;
  const open =
    (picture.href === null ? null : openable(picture.href, host))?.open ??
    (openPicture ? () => openPicture(picture) : () => setEnlarged(true));
  const ratio = size ? size.width / size.height : 16 / 10;
  // A badge or an icon keeps its own size: only a photo fills the line.
  const natural = size && (small || size.width <= 160) ? size : null;
  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={picture.alt || "Image"}
        onPress={open}
        style={
          natural
            ? { width: natural.width, height: natural.height, maxWidth: "100%" }
            : [
                styles.photo,
                {
                  aspectRatio: ratio,
                  maxHeight: TALLEST,
                  backgroundColor: size ? undefined : look.raised,
                },
              ]
        }
      >
        <Image
          source={{ uri: picture.src }}
          contentFit="contain"
          contentPosition="left"
          cachePolicy="memory-disk"
          recyclingKey={picture.src}
          transition={size ? 0 : 150}
          style={StyleSheet.absoluteFill}
          onLoad={({ source }) => {
            remember(picture.src, source.width, source.height);
            if (!size) setSize({ width: source.width, height: source.height });
          }}
          onError={() => setFailed(true)}
        />
      </Pressable>
      {enlarged && (
        <Viewer
          source={AddressedPicture}
          pictures={[
            { name: picture.alt || "Picture", image: true, uri: picture.src },
          ]}
          index={0}
          close={() => setEnlarged(false)}
        />
      )}
    </>
  );
}

function Drawn(props: { picture: Picture; look: Look; small: boolean }) {
  const drawn = useMarkdownHost().renderPicture?.(props.picture);
  return drawn === undefined ? <One {...props} /> : drawn;
}

export const Pictures = memo(function Pictures({
  pictures,
  look,
}: {
  pictures: readonly Picture[];
  look: Look;
}) {
  return (
    <View style={styles.group}>
      {pictures.map((picture, index) => (
        <Drawn
          key={index}
          picture={picture}
          look={look}
          small={pictures.length > 1}
        />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  group: { width: "100%", flexDirection: "row", flexWrap: "wrap", gap: 8 },
  photo: { width: "100%", borderRadius: 10, overflow: "hidden" },
  missing: { fontSize: 14, lineHeight: 20, fontStyle: "italic" },
});
