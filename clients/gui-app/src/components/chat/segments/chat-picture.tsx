import { ChatPictureFailureContext } from "./chat-picture-failure";
import { useState, type ReactElement } from "react";
import { useChatAttachmentScope } from "../chat-attachment-scope-context";

interface Picture {
  readonly hash: string;
  readonly children: ReactElement;
}

/** The caller keys this by record, block and source. A different chat or
 * a removed resolution also unmounts both copies and releases their URLs. */
export function ChatPicture(props: Picture): ReactElement {
  const scope = useChatAttachmentScope();
  if (!scope?.client) return props.children;
  return (
    <MountedPicture
      key={JSON.stringify([scope.hostId, scope.epicId, scope.chatId])}
      {...props}
    />
  );
}

function MountedPicture(next: Picture): ReactElement {
  const [drawn, setDrawn] = useState<Picture | null>(null);
  const previous = drawn?.hash === next.hash ? null : drawn;
  async function reveal(
    image: HTMLImageElement,
    picture: Picture,
  ): Promise<void> {
    try {
      await image.decode();
    } catch {
      if (image.isConnected) setDrawn(null);
      return;
    }
    if (image.isConnected) setDrawn(picture);
  }
  // Keep the decoded element itself, including the hook that holds its blob
  // URL. Changing visibility preserves the incoming element and its layout.
  function layer(picture: Picture, hidden: boolean): ReactElement {
    return (
      <span
        key={picture.hash}
        className={hidden ? "hidden" : "contents"}
        onErrorCapture={() => setDrawn(null)}
        onLoadCapture={(event) => {
          const image = event.target;
          if (!(image instanceof HTMLImageElement)) return;
          if (!hidden) {
            setDrawn(picture);
            return;
          }
          void reveal(image, picture);
        }}
      >
        <ChatPictureFailureContext value={hidden ? () => setDrawn(null) : null}>
          {picture.children}
        </ChatPictureFailureContext>
      </span>
    );
  }
  return (
    <>
      {previous ? layer(previous, false) : null}
      {layer(next, previous !== null)}
    </>
  );
}
