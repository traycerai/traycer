/**
 * A person types in a document's real tile while the window moves between
 * servers. The tile is the app's own (`CollabTileBody` with its Tiptap
 * editor); the session controller, registry, workers and stores are the real
 * ones, and only the servers' frames are scripted (the pool and computer
 * servers are the release rig's). Keys go through the keyboard to whatever
 * holds the focus, as a person's do: nothing here writes to the editor.
 */
import { act, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { expect } from "vitest";
import { CollabTileBody } from "@/components/epic-canvas/renderers/collab-tile-body";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { hostRpcRegistry, HostRuntimeProvider } from "@/lib/host";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionProvider } from "@/providers/epic-session-provider";
import { FollowMountedEpicSession } from "@/lib/registries/test-support/follow-mounted-epic-session";
import type { ReactNode } from "react";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import {
  openReleaseRig,
  type ReleaseRig,
  type ReleaseRigOptions,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";

export type FocusOwner =
  | "editor"
  | "companion-editor"
  | "chat-input"
  | "elsewhere";

export interface CaretReading {
  /** The paragraph the caret (or the selection's start) is in, from 0. */
  readonly paragraph: number;
  /** The characters before it in that paragraph. */
  readonly offset: number;
  /** The text selected; empty for a caret. */
  readonly selected: string;
}

export interface FocusRig {
  /** The pool and computer servers, as the release rig scripts them. */
  readonly servers: ReleaseRig;
  /** The live editor root, for checking identity across a document handoff. */
  readonly editorRoot: () => HTMLElement | null;
  /** The companion editor root, when the rig opened a second document. */
  readonly companionEditorRoot: () => HTMLElement | null;
  /** What the editor shows, paragraph by paragraph. */
  readonly text: () => readonly string[];
  readonly companionText: () => readonly string[];
  /** The second editor of the same body, when the rig mounted one. */
  readonly siblingEditorRoot: () => HTMLElement | null;
  readonly siblingText: () => readonly string[];
  /** The person closes the first tile; a sibling tile of the body stays open. */
  readonly closeOriginTile: () => void;
  readonly closePane: () => void;
  /** Where the caret or selection is in the editor; null when it is not in it. */
  readonly caret: () => CaretReading | null;
  /** What holds the keyboard focus now. */
  readonly focusOwner: () => FocusOwner;
  /** The person clicks into the line, `offset` characters from its start. */
  readonly clickInto: (paragraph: number, offset: number) => Promise<void>;
  /** The person selects `from` to `to` of a line with the mouse. */
  readonly selectRange: (
    paragraph: number,
    from: number,
    to: number,
  ) => Promise<void>;
  /** The person clicks into the chat input beside the document. */
  readonly clickIntoChatInput: () => Promise<void>;
  /** The keys, sent to whatever holds the focus. */
  readonly press: (keys: string) => Promise<void>;
  /** The keys, without advancing or flushing either scripted server. */
  readonly typeKeys: (keys: string) => Promise<void>;
  /**
   * The pool takes and answers what the window sent it, batch after batch,
   * until the window has nothing more to send it: each batch is sent only
   * once the one before it is answered.
   */
  readonly poolAnswersAll: (position: number | undefined) => Promise<void>;
  /** What the chat input holds. */
  readonly chatInputValue: () => string;
  /**
   * Drive the servers until the editor and the computer show `text`, with
   * nothing held, owed or kept.
   */
  readonly reaches: (text: readonly string[]) => Promise<void>;
}

export interface FocusRigOptions extends ReleaseRigOptions {
  readonly paragraphs: readonly string[];
  /** Scripted external RPC transport for real comments and image operations. */
  readonly hostClient?: HostClient<HostRpcRegistry> | null;
  readonly runnerHost?: IRunnerHost;
  readonly beforeEditorMount?: (servers: ReleaseRig) => void;
  readonly useRealProvider?: boolean;
  /** Mount a second tile of the same body beside the first. */
  readonly siblingTile?: boolean;
}

const TILE_NODE_ID = "tile-focus";

function paragraphsOf(root: HTMLElement): readonly HTMLElement[] {
  return Array.from(root.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement,
  );
}

function textNodeAt(
  paragraph: HTMLElement,
  offset: number,
): { readonly node: Node; readonly offset: number } {
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  let last: Node | null = null;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    last = node;
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
  }
  if (last === null) return { node: paragraph, offset: 0 };
  return { node: last, offset: last.textContent?.length ?? 0 };
}

export async function openFocusRig(
  options: FocusRigOptions,
): Promise<FocusRig> {
  const servers = await openReleaseRig({
    ...options,
    recordMountedEditor: false,
  });
  options.beforeEditorMount?.(servers);
  const epicId = `epic-${options.name}`;
  const queryClient = createAppQueryClient();
  const runnerHost = options.runnerHost ?? createFakeRunnerHost({});
  const user = userEvent.setup();
  // A real provider answers readiness for its own tab, which the tile must name.
  const viewTabId =
    options.useRealProvider === true ? `tab-${options.name}` : "view-focus";

  // The tile and a chat input beside it. The tile is mounted before the
  // release rig's stand-in for it is closed, so the body is never undemanded.
  const wrapSession = (children: ReactNode, paneOpen: boolean) => {
    if (!paneOpen) return null;
    return options.useRealProvider === true ? (
      <EpicSessionProvider epicId={epicId} tabId={`tab-${options.name}`}>
        {children}
      </EpicSessionProvider>
    ) : (
      <FollowMountedEpicSession epicId={epicId}>
        {children}
      </FollowMountedEpicSession>
    );
  };
  // The rendered tree, so a rerender can drop only the keyed first tile.
  const tree = (withOrigin: boolean, withPane: boolean) => (
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={null}
          invalidator={null}
          requestId={null}
          remoteFetcher={null}
          fallback={null}
        >
          {wrapSession(
            <EpicSessionHostClientContext.Provider
              value={options.hostClient ?? null}
            >
              <TabHostProvider hostId="host-a">
                {withOrigin ? (
                  <CollabTileBody
                    key="origin-tile"
                    node={{
                      id: servers.artifactId,
                      type: "spec",
                      name: "Document",
                      instanceId: TILE_NODE_ID,
                      hostId: "host-a",
                    }}
                    viewTabId={viewTabId}
                    tileId={TILE_NODE_ID}
                    isActive
                    testId="focus-tile"
                  />
                ) : null}
                {options.siblingTile === true && (
                  <CollabTileBody
                    node={{
                      id: servers.artifactId,
                      type: "spec",
                      name: "Document",
                      instanceId: "sibling-tile",
                      hostId: "host-a",
                    }}
                    viewTabId={viewTabId}
                    tileId="sibling-tile"
                    isActive={false}
                    testId="sibling-tile"
                  />
                )}
                {servers.companionArtifactId !== null && (
                  <CollabTileBody
                    node={{
                      id: servers.companionArtifactId,
                      type: "spec",
                      name: "Companion document",
                      instanceId: "companion-tile",
                      hostId: "host-a",
                    }}
                    viewTabId={viewTabId}
                    tileId="companion-tile"
                    isActive={false}
                    testId="companion-tile"
                  />
                )}
              </TabHostProvider>
              <input aria-label="Chat input" data-testid="chat-input" />
            </EpicSessionHostClientContext.Provider>,
            withPane,
          )}
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>
  );
  const view = render(tree(true, true));
  const editorRoot = () =>
    view
      .queryByTestId("focus-tile")
      ?.querySelector<HTMLElement>(".ProseMirror") ?? null;
  const companionRoot = () =>
    view
      .queryByTestId("companion-tile")
      ?.querySelector<HTMLElement>(".ProseMirror") ?? null;
  const siblingRoot = () =>
    view
      .queryByTestId("sibling-tile")
      ?.querySelector<HTMLElement>(".ProseMirror") ?? null;
  await waitFor(() => {
    expect(editorRoot()).not.toBeNull();
    if (options.siblingTile === true) expect(siblingRoot()).not.toBeNull();
    if (servers.companionArtifactId !== null)
      expect(companionRoot()).not.toBeNull();
  });
  servers.closeTile();

  const chatInput = (): HTMLInputElement => {
    const input = view.getByTestId("chat-input");
    if (!(input instanceof HTMLInputElement))
      throw new Error("expected the chat input");
    return input;
  };
  const readText = (root: HTMLElement | null): readonly string[] =>
    root === null
      ? []
      : paragraphsOf(root).map((paragraph) => paragraph.textContent);
  const text = () => readText(editorRoot());
  const caret = (): CaretReading | null => {
    const root = editorRoot();
    const selection = window.getSelection();
    if (root === null || selection === null || selection.rangeCount === 0)
      return null;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.startContainer)) return null;
    const paragraphs = paragraphsOf(root);
    const paragraph = paragraphs.findIndex((candidate) =>
      candidate.contains(range.startContainer),
    );
    const owner = paragraphs.at(paragraph);
    if (paragraph < 0 || owner === undefined) return null;
    const before = document.createRange();
    before.setStart(owner, 0);
    before.setEnd(range.startContainer, range.startOffset);
    return {
      paragraph,
      offset: before.toString().length,
      selected: range.toString(),
    };
  };
  const focusOwner = (): FocusOwner => {
    const active = document.activeElement;
    const root = editorRoot();
    if (active === null || active === document.body) return "elsewhere";
    if (root !== null && root.contains(active)) return "editor";
    if (companionRoot()?.contains(active)) return "companion-editor";
    if (active === chatInput()) return "chat-input";
    return "elsewhere";
  };
  const placeSelection = async (
    paragraph: number,
    from: number,
    to: number,
  ) => {
    const root = editorRoot();
    if (root === null) throw new Error("expected the editor");
    const line = paragraphsOf(root).at(paragraph);
    if (line === undefined) throw new Error("expected the line to click into");
    act(() => root.focus());
    const start = textNodeAt(line, from);
    const end = textNodeAt(line, to);
    await act(() => {
      const selection = window.getSelection();
      if (selection === null) throw new Error("expected the DOM selection");
      selection.setBaseAndExtent(
        start.node,
        start.offset,
        end.node,
        end.offset,
      );
      // Deliver the user's DOM selection before jsdom's deferred event races
      // with the editor's focus synchronization.
      return document.dispatchEvent(new Event("selectionchange"));
    });
  };

  let poolAnswered = 0;
  return {
    servers,
    editorRoot,
    companionEditorRoot: companionRoot,
    text,
    companionText: () => readText(companionRoot()),
    siblingEditorRoot: siblingRoot,
    siblingText: () => readText(siblingRoot()),
    closePane: () => view.rerender(tree(false, false)),
    closeOriginTile: () => {
      view.rerender(tree(false, true));
    },
    caret,
    focusOwner,
    clickInto: (paragraph, offset) => placeSelection(paragraph, offset, offset),
    selectRange: placeSelection,
    clickIntoChatInput: async () => {
      await act(async () => {
        await user.click(chatInput());
      });
    },
    press: async (keys) => {
      await act(async () => {
        await user.keyboard(keys);
      });
      await servers.send();
      await servers.drive();
    },
    typeKeys: async (keys) => {
      await act(async () => {
        await user.keyboard(keys);
      });
    },
    poolAnswersAll: async (position) => {
      for (;;) {
        await servers.send();
        const sent = servers.snapshot().poolWrites;
        if (sent === poolAnswered) return;
        await servers.poolAnswers(position, sent - poolAnswered);
        poolAnswered = sent;
      }
    },
    chatInputValue: () => chatInput().value,
    reaches: async (expected) => {
      await waitFor(
        async () => {
          await servers.drive();
          const now = servers.snapshot();
          expect({
            editor: text(),
            computer: now.computer,
            held: now.held,
            unsynced: now.unsynced,
            retained: now.retained,
            carrySources: now.carrySources,
          }).toEqual({
            editor: expected,
            computer: expected,
            held: null,
            unsynced: false,
            retained: 0,
            carrySources: 0,
          });
        },
        { timeout: 4000 },
      );
    },
  };
}
