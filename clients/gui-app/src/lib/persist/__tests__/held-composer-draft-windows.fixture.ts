/**
 * Two windows of the desktop app on one chat: what is written in the one whose
 * computer still asks for access is not in the chat's draft, which the other
 * window saves to that computer.
 */
import type { JsonContent } from "@traycer/protocol/common/registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  computerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import {
  address,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

export const WAITING = { content: composerDoc("written while waiting") };

export const draftOf = (window: Renderer) =>
  window.composer.readComposerDraftSnapshot(address);

export function setupHeldDraftWindows() {
  const harness = createMirroredDraftDeliveryHarness();

  /** Window one has the chat open, with `saved` as its draft, and window two waits. */
  async function openTwoWindows(saved: string | null) {
    installFreshIndexedDb();
    const { main, ledger, renderer: open } = await harness.start();
    const computer = computerDrafts(target.hostId, target.accountId);
    const { session, listed } = mirrorComputer(open.mirror, computer);
    await listed;
    open.mirror.bindComposerDraftHost(address, target.hostId);
    if (saved !== null) {
      open.composer.useComposerDraftStore
        .getState()
        .setSnapshot(address, composerDoc(saved), null);
      open.composer.recordComposerAuthoredEdit(address);
      await session.flush(null);
      await main.flush();
    }
    const openWaiting = async (windowId: string) => {
      const window = await harness.openRendererBeforeSnapshot(
        main,
        ledger,
        windowId,
        null,
      );
      await mirrorComputer(window.mirror, computer).listed;
      // This window's own instance: each window is opened over fresh modules.
      const held = await import("@/stores/composer/held-composer-draft");
      return { window, held };
    };
    return {
      main,
      open,
      openWaiting,
      /** Everything any window has to say reaches the computer. */
      settle: async (): Promise<void> => {
        await main.flush();
        await session.refresh();
        await session.flush(null);
        await main.flush();
      },
      /** The texts the computer was sent, once each: every window sends a draft. */
      sent: (): readonly JsonContent[] => {
        const texts = new Map<string, JsonContent>();
        for (const write of computer.upserts) {
          if (write.kind !== "chat-composer")
            throw new Error("expected a chat's draft");
          const { content } = write.portable;
          texts.set(JSON.stringify(content), content);
        }
        return [...texts.values()];
      },
    };
  }

  return openTwoWindows;
}
