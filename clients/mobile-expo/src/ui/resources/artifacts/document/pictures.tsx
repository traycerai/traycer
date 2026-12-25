import { Image } from "expo-image";
import { useEffect, useReducer, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { toByteArray } from "react-native-quick-base64";
import { call, type Remote } from "../../../../live/directory/rpc";
import { useAppearance } from "../../../appearance";
import { onAccountLeft } from "../../../auth/account-scope";
import { AppText } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { ImageView } from "../../files/AssetView";
import { storeAsset, type Asset } from "../../files/assets";

interface Source {
  readonly remote: Remote;
  readonly epicId: string;
  readonly artifactId: string;
  readonly hash: string;
}

const KEPT = 48;
/** Pictures already on the phone by content, oldest use first. */
const held = new Map<string, Asset>();
// Their files leave the phone with the account.
onAccountLeft(() => held.clear());
const DOWNLOAD_POLL_MS = 1_500;
const TALLEST = 520;

class Missing extends Error {}

/** Holds a picture's bytes, so the phone that has them never asks for them. */
export function remember(hash: string, asset: Asset): void {
  held.delete(hash);
  held.set(hash, asset);
  for (const oldest of held.keys()) {
    if (held.size <= KEPT) return;
    held.delete(oldest);
  }
}

/** `null` while the computer itself is still fetching the picture. */
async function read(source: Source): Promise<Asset | null> {
  const { remote, hash, ...place } = source;
  const reply = await call(
    remote,
    "epic.fetchArtifactAttachment",
    { ...place, hash },
    null,
  );
  if (!reply.ok) {
    if (reply.reason === "downloading") return null;
    throw new Missing();
  }
  const bytes = toByteArray(reply.bytesBase64);
  const extension = reply.mediaType.replace(/^.*\//, "").replace(/\+.*$/, "");
  const asset: Asset = {
    uri: await storeAsset(
      JSON.stringify([remote.userId, hash]),
      `Picture.${extension}`,
      (file) => file.write(bytes),
    ),
    mediaType: reply.mediaType,
    sizeBytes: bytes.length,
    width: null,
    height: null,
  };
  remember(hash, asset);
  return asset;
}

type State =
  | { readonly status: "loading" }
  | { readonly status: "failed"; readonly missing: boolean }
  | { readonly status: "ready"; readonly asset: Asset };

/** A picture kept with the artifact. A tap shows it on the whole screen. */
export function AttachedPicture({
  remote,
  epicId,
  artifactId,
  hash,
  alt,
}: Source & { readonly alt: string }) {
  const go = useNavigator();
  const { colors } = useAppearance();
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  const [state, setState] = useState<State>(() => {
    const asset = held.get(hash);
    return asset === undefined
      ? { status: "loading" }
      : { status: "ready", asset };
  });
  const [ratio, setRatio] = useState(16 / 10);
  const settled = state.status === "ready";
  useEffect(() => {
    if (settled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let open = true;
    const ask = (): void => {
      read({ remote, epicId, artifactId, hash }).then(
        (asset) => {
          if (!open) return;
          if (asset === null) timer = setTimeout(ask, DOWNLOAD_POLL_MS);
          else setState({ status: "ready", asset });
        },
        (error: unknown) => {
          if (open)
            setState({ status: "failed", missing: error instanceof Missing });
        },
      );
    };
    ask();
    return () => {
      open = false;
      if (timer !== null) clearTimeout(timer);
    };
  }, [artifactId, attempt, epicId, hash, remote, settled]);
  if (state.status === "failed")
    return (
      <Pressable
        accessibilityRole="button"
        disabled={state.missing}
        onPress={() => {
          setState({ status: "loading" });
          retry();
        }}
      >
        <AppText kind="footnote" tone="muted">
          {state.missing
            ? "This image isn’t available."
            : "Couldn’t load this image. Tap to retry."}
        </AppText>
      </Pressable>
    );
  if (state.status === "loading")
    return (
      <View
        accessible
        accessibilityLabel="Loading image"
        style={[
          styles.picture,
          { aspectRatio: ratio, backgroundColor: colors.fill },
        ]}
      />
    );
  const { asset } = state;
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={alt || "Image"}
      style={[styles.picture, { aspectRatio: ratio }]}
      onPress={() =>
        go.push({
          title: alt || "Image",
          render: () => <ImageView asset={asset} name={alt || "Image"} />,
        })
      }
    >
      <Image
        source={{ uri: asset.uri }}
        contentFit="contain"
        contentPosition="left"
        style={StyleSheet.absoluteFill}
        onLoad={({ source }) => setRatio(source.width / source.height)}
        onError={() => {
          held.delete(hash);
          setState({ status: "failed", missing: false });
        }}
      />
    </Pressable>
  );
}

/** A picture on its way into the document. */
export function ComingPicture({ uri }: { uri: string }) {
  const [ratio, setRatio] = useState(16 / 10);
  return (
    <View
      accessible
      accessibilityLabel="Adding image"
      style={[styles.picture, styles.coming, { aspectRatio: ratio }]}
    >
      <Image
        source={{ uri }}
        contentFit="contain"
        contentPosition="left"
        style={[StyleSheet.absoluteFill, styles.faint]}
        onLoad={({ source }) => setRatio(source.width / source.height)}
      />
      <ActivityIndicator />
    </View>
  );
}

const styles = StyleSheet.create({
  coming: { justifyContent: "center", marginTop: 14 },
  faint: { opacity: 0.4 },
  picture: {
    width: "100%",
    maxHeight: TALLEST,
    borderRadius: 10,
    borderCurve: "continuous",
    overflow: "hidden",
  },
});
