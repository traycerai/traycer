import type { JsonContent } from "@traycer/protocol/common/registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const FILE_ONLY: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: "seed-file",
            fileName: "notes.txt",
            mimeType: "text/plain",
            size: 4,
            hash: "seed-file-hash",
          },
        },
      ],
    },
  ],
};

/** The stored drafts, oldest first: text, empty, an attachment only. */
const STORED_DRAFTS: readonly {
  readonly id: string;
  readonly content: JsonContent | null;
}[] = [
  {
    id: "seed-draft-1",
    content: typed("Plan the release notes for the next version"),
  },
  { id: "seed-draft-2", content: null },
  {
    id: "seed-draft-3",
    content: typed("Look into the flaky relay reconnect test"),
  },
  { id: "seed-draft-4", content: FILE_ONLY },
  { id: "seed-draft-5", content: null },
  { id: "seed-draft-6", content: typed("Draft the onboarding email") },
];

/**
 * A person upgrading with six stored drafts open (three with text, one an
 * attachment only, two empty), plus Settings and History: the tabs behind the
 * Tasks list screenshots. The tab commands are the real ones, so the device's
 * rule for how many drafts stay open decides what is left.
 */
export function seedDraftsAndSystemTabs(): void {
  for (const { id, content } of STORED_DRAFTS) {
    tabCommandCoordinator.activateTab({
      kind: "draft",
      draftId: id,
      settings: null,
      create: true,
    });
    if (content !== null) {
      useLandingDraftStore.getState().setDraftContent(id, content, null);
    }
  }
  tabCommandCoordinator.activateTab({
    kind: "system",
    systemKind: "settings",
    name: "Settings",
    lastPath: "/settings",
  });
  tabCommandCoordinator.activateTab({
    kind: "system",
    systemKind: "history",
    name: "History",
    lastPath: "/history",
  });
}
