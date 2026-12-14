import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  mentionAttachmentFromAttrs,
  type MentionAttachment,
} from "@traycer/protocol/common/composer-mention-attrs";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";

/**
 * A sent message's last token: the text the person typed ends there, so an
 * attachment that names it is a mention, not a word still being typed.
 */

afterEach(cleanup);

function attachment(attrs: Record<string, unknown>): MentionAttachment {
  const mention = mentionAttachmentFromAttrs(attrs);
  if (mention === null) throw new Error("not a mention");
  return mention;
}

const FILE = attachment({
  contextType: "file",
  path: "src/app.tsx",
  relPath: "src/app.tsx",
  absolutePath: "/repo/src/app.tsx",
  pathKind: "file",
});
const PAGE = attachment({
  contextType: "html",
  epicId: "other-task",
  id: "page-1",
  artifactId: "page-1",
  label: "A page",
});

function send(content: string, attachments: readonly MentionAttachment[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatUserMessageContent
        content={content}
        attachments={[...attachments]}
        openMentions
      />
    </QueryClientProvider>,
  ).container;
}

function chips(container: HTMLElement): HTMLElement[] {
  return [
    ...container.querySelectorAll<HTMLElement>(
      "[data-composer-chip='mention']",
    ),
  ];
}

describe("a mention that ends a sent message", () => {
  it.each([
    ["a file", FILE],
    ["an artifact of another task", PAGE],
  ])("draws %s as the chip that opens it", (_kind, mention) => {
    const container = send(`see @${mention.path}`, [mention]);

    const [chip] = chips(container);
    expect(chips(container)).toHaveLength(1);
    expect(chip.tagName).toBe("BUTTON");
  });

  it("keeps the full stop after it as text outside the chip", () => {
    const container = send(`see @${FILE.path}.`, [FILE]);

    const [chip] = chips(container);
    expect(chip.tagName).toBe("BUTTON");
    expect(chip.textContent?.endsWith(".")).toBe(false);
    expect(container.textContent?.endsWith(".")).toBe(true);
  });

  it("keeps a token no attachment names as text", () => {
    const container = send("see @src/other.ts", [FILE]);

    expect(chips(container)).toHaveLength(0);
    expect(container.textContent).toContain("@src/other.ts");
  });
});
