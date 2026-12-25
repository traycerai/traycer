/**
 * A text-only box takes plain text from a paste and nothing else: no chip, no
 * link or path read out of the clipboard, no file, and no drop. Mounted as the
 * opening record mounts it. Setup: `chat-tile-startup-handoff-test-support.tsx`.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, type Mock } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import { harnessRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  answers,
  installChatTileStartupHandoffHooks,
  queryClient,
  TILE,
  TooltipProvider,
} from "./chat-tile-startup-handoff-test-support";

installChatTileStartupHandoffHooks();

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

async function mountBox(hold: (content: JsonContent) => void) {
  const { OpeningChatComposerOwner } =
    await import("../restored-chat-composer");
  const { ThemeProvider } = await import("@/providers/theme-provider");
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider delayDuration={0}>
          <OpeningChatComposerOwner
            tile={TILE}
            topJoin={null}
            hostId="host-1"
            preLive={{
              isActive: true,
              settingsSeed: SETTINGS,
              workspaceControls: null,
              onSubmitMessage: null,
              topSpacing: "normal",
              sendDisabled: false,
              sendDisabledHint: null,
              sendDisabledNotice: "toast",
              activeTurnStatus: "running",
              stopDisabled: false,
              onStopTurn: null,
              restoredDraft: {
                mayEdit: () => true,
                onConfirmation: undefined,
                unsent: {
                  start: null,
                  startSelection: null,
                  hold,
                  holdSelection: () => undefined,
                  placeholder: null,
                  sendOnly: false,
                },
              },
            }}
            routeMatches
            presented
            liveReadOnly={false}
            composing={false}
          >
            {null}
          </OpeningChatComposerOwner>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return screen.findByRole("textbox");
}

/** A clipboard carrying what a copy out of a composer, a page and a file manager carries. */
function clipboard(entries: Readonly<Record<string, string>>, files: boolean) {
  const types = files
    ? [...Object.keys(entries), "Files"]
    : Object.keys(entries);
  return {
    types,
    files: [] as File[],
    getData: (type: string) => entries[type] ?? "",
  };
}

const RICH: Readonly<Record<string, string>> = {
  "application/x-traycer-composer+json": JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "fileAttachment",
            attrs: { path: "/repo/README.md", name: "README.md" },
          },
        ],
      },
    ],
  }),
  "text/html":
    '<p data-traycer-composer-content="true"><span data-type="fileAttachment">README.md</span></p>',
  "text/uri-list": "file:///repo/README.md",
  "text/plain": "see the readme",
};

function nodeTypes(content: JsonContent): string[] {
  return [
    content.type ?? "",
    ...(content.content ?? []).flatMap((child) => nodeTypes(child)),
  ];
}

function lastHeld(hold: Mock<(content: JsonContent) => void>): JsonContent {
  const content = hold.mock.lastCall?.[0];
  if (content === undefined) throw new Error("nothing was held");
  return content;
}

describe("a text-only box's intake", () => {
  it("takes the plain text of a paste that also carries a chip, markup, a file link and a path, and nothing else", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    const editor = await mountBox(hold);

    fireEvent.paste(editor, { clipboardData: clipboard(RICH, false) });

    await waitFor(() => expect(hold).toHaveBeenCalled());
    const held = lastHeld(hold);
    expect(nodeTypes(held).filter((type) => type !== "")).toEqual([
      "doc",
      "paragraph",
      "text",
    ]);
    expect(JSON.stringify(held)).toContain("see the readme");
  });

  it("inserts nothing from a paste that carries files", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    const editor = await mountBox(hold);

    fireEvent.paste(editor, { clipboardData: clipboard(RICH, true) });

    expect(hold).not.toHaveBeenCalled();
    expect(editor.textContent).toBe("");
  });

  it("makes a paragraph of each line of a multi-line paste", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    const editor = await mountBox(hold);

    fireEvent.paste(editor, {
      clipboardData: clipboard(
        { "text/plain": "first line\r\nsecond line\nthird line" },
        false,
      ),
    });

    await waitFor(() => expect(hold).toHaveBeenCalled());
    expect(
      (lastHeld(hold).content ?? []).map((block) => [
        block.type,
        block.content?.[0]?.text,
      ]),
    ).toEqual([
      ["paragraph", "first line"],
      ["paragraph", "second line"],
      ["paragraph", "third line"],
    ]);
  });

  it("leaves its model picker, permissions control and attach button inert", async () => {
    answers.showToolbar = true;
    answers.harnesses = [harnessRow("claude", {})];
    await mountBox(vi.fn());

    const controls = [
      await screen.findByRole("button", { name: "sonnet" }),
      screen.getByRole("button", { name: "Supervised" }),
      screen.getByRole("button", { name: "Attach" }),
    ];

    expect(
      controls.map((control) => control.closest("[inert]") !== null),
    ).toEqual([true, true, true]);
  });

  it("refuses a drag over it, and takes nothing from a drop", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    const editor = await mountBox(hold);
    const transfer = {
      ...clipboard({ "text/plain": "dropped text" }, true),
      dropEffect: "copy",
    };

    fireEvent.dragOver(editor, { dataTransfer: transfer });
    fireEvent.drop(editor, { dataTransfer: transfer });

    expect(transfer.dropEffect).toBe("none");
    expect(hold).not.toHaveBeenCalled();
    expect(editor.textContent).toBe("");
  });
});
