import type { ReactElement } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { composerChipHtmlAttributes } from "@/lib/composer/composer-chip-html";
import { useSentImageBytes } from "@/lib/composer/sent-image-bytes";
import { stringValue } from "@/lib/composer/tiptap-json-content";

/**
 * What a chip in a sent message copies as. The chip is `select-none`, so the
 * browser's copy of a selection skips its label; this twin is drawn at no size
 * inside the chip and carries the chip's clipboard text (`Image#1`,
 * `notes.pdf`, `@src/app.tsx`, `/review`) along with the attributes the prompt
 * box parses back into the same chip on paste. Find and screen readers read the
 * chip, so the twin is hidden from both. How it is drawn is in `index.css`.
 */
export function ComposerChipClipboardTwin(props: {
  readonly node: JsonContent;
  readonly text: string;
}): ReactElement {
  return (
    <span
      {...composerChipHtmlAttributes(props.node)}
      data-composer-chip-twin=""
      aria-hidden
    >
      {props.text}
    </span>
  );
}

/**
 * A sent image's twin. Once the image's bytes have been fetched it carries
 * them in place of its hash, so that a paste anywhere attaches the real image;
 * a node carries exactly one payload, bytes or a hash.
 */
export function SentImageClipboardTwin(props: {
  readonly node: JsonContent;
  readonly text: string;
}): ReactElement {
  const bytes = useSentImageBytes(stringValue(props.node.attrs?.hash));
  const node =
    bytes === null
      ? props.node
      : {
          ...props.node,
          attrs: { ...props.node.attrs, hash: null, b64content: bytes },
        };
  return <ComposerChipClipboardTwin node={node} text={props.text} />;
}
