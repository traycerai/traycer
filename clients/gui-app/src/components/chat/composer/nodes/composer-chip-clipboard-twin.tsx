import type { ReactElement } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { composerChipHtmlAttributes } from "@/lib/composer/composer-chip-html";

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
