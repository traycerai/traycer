import { useEffect, useState } from "react";
import { Image, Modal, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { ChatAttachment, ComputerClient } from "../../client";
import { Action, common, Loading, useAppearance } from "../appearance";
import { Button, layout } from "../parts";

export function AttachmentViewer({
  attachment,
  remote,
  taskId,
  chatId,
  close,
}: {
  attachment: ChatAttachment;
  remote: ComputerClient["remote"];
  taskId: string;
  chatId: string;
  close: () => void;
}) {
  const { colors } = useAppearance();
  const [uri, setUri] = useState(attachment.uri);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (attachment.uri) return;
    if (!remote || !attachment.hash || remote.signal.aborted) return;
    let current = true;
    void remote.session
      .sendUnary(
        "epic.readChatAttachment",
        { epicId: taskId, chatId, hash: attachment.hash },
        null,
        remote.signal,
        null,
        undefined,
        false,
        null,
      )
      .then(
        (reply) => {
          if (!current) return;
          if (reply.ok)
            setUri("data:" + reply.mediaType + ";base64," + reply.bytesBase64);
          else setFailed(true);
        },
        () => {
          if (current) setFailed(true);
        },
      );
    return () => {
      current = false;
    };
  }, [remote, attachment, taskId, chatId, attempt]);
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={close}
    >
      <SafeAreaView
        edges={["bottom"]}
        style={[common.fill, { backgroundColor: colors.background }]}
      >
        <View style={layout.line}>
          <Text
            numberOfLines={1}
            style={{
              fontSize: 16,
              fontWeight: "600",
              color: colors.text,
              flex: 1,
            }}
          >
            {attachment.name}
          </Text>
          <Button label="Close image" icon="x" onPress={close} />
        </View>
        {failed ||
        (!uri && (!remote || !attachment.hash || remote.signal.aborted)) ? (
          <View style={common.center}>
            <Text style={{ color: colors.muted }}>
              Couldn’t open this image.
            </Text>
            <Action
              label="Try again"
              onPress={() => {
                setUri(attachment.uri);
                setFailed(false);
                retry((v) => v + 1);
              }}
            />
          </View>
        ) : uri ? (
          <ScrollView
            contentContainerStyle={common.fill}
            maximumZoomScale={5}
            minimumZoomScale={1}
            centerContent
          >
            <Image
              accessibilityLabel={attachment.name}
              style={common.fill}
              resizeMode="contain"
              source={{ uri }}
              onError={() => setFailed(true)}
            />
          </ScrollView>
        ) : (
          <Loading label="Opening image…" />
        )}
      </SafeAreaView>
    </Modal>
  );
}
