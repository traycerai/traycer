import type { ReactNode } from "react";
import type { ChatAttachment } from "../../client";
import { useChatPicture, type PictureState } from "./images";
import { AddressedPicture, Viewer } from "./pictures/Viewer";

interface SourceProps {
  readonly picture: ChatAttachment;
  readonly children: (file: PictureState) => ReactNode;
}

function StoredPicture({ picture, children }: SourceProps) {
  return children(useChatPicture(picture.hash ?? null, null));
}

function ChatPicture(props: SourceProps) {
  return props.picture.uri === undefined ? (
    <StoredPicture {...props} />
  ) : (
    <AddressedPicture {...props} />
  );
}

/** Pictures of the open chat, full screen. */
export function PictureViewer(props: {
  pictures: readonly ChatAttachment[];
  index: number;
  close: () => void;
}) {
  return <Viewer {...props} source={ChatPicture} />;
}
