import { toast } from "sonner";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { TaskListBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { invalidateTaskListsAfterKindChange } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { isSilentHostError } from "@/lib/host-error-toast";
import { queryClient } from "@/lib/query-client";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

const FACTORY_KIND_FAILED =
  "Your task was created, but it couldn't be made a factory.";

/**
 * How long a new factory waits for its task to reach the cloud. A Personal
 * task is created on this computer and promoted afterwards, and the host
 * refuses the kind (`E_INVALID_ARGUMENT`) until it can say the task's home is
 * the cloud.
 */
const CLOUD_HOME_WAIT_MS = 180_000;
const CLOUD_HOME_RETRY_FIRST_MS = 1_000;
const CLOUD_HOME_RETRY_MAX_MS = 15_000;

type FactoryContact =
  | { readonly kind: "known"; readonly chatId: string }
  /** Its first agent is still being started on a sandbox. */
  | { readonly kind: "awaiting" }
  | { readonly kind: "none" };

/**
 * A new factory's kind, colour and contact, still to be written on the task
 * it was created as. Kept by task id until every part is written, so Try
 * again writes what is still missing on that same task and never creates or
 * sends anything again.
 */
interface FactoryLanding {
  readonly hostId: string;
  readonly epicId: string;
  readonly badgeColor: TaskListBadgeColor | null;
  readonly contact: FactoryContact;
  /** The contact the last written kind carried; `undefined` before any. */
  readonly writtenContactChatId: string | null | undefined;
}

export interface FactoryLandingInput {
  readonly hostId: string;
  readonly epicId: string;
  readonly badgeColor: TaskListBadgeColor | null;
  /**
   * The chat the first message opened, or `null` when the first agent starts
   * later on a sandbox: that agent's chat becomes the contact once the
   * sandbox has it.
   */
  readonly contactChatId: string | null;
}

const landings = new Map<string, FactoryLanding>();
const writing = new Set<string>();

/** Make the task `input.epicId` was created as a factory. */
export function landFactory(input: FactoryLandingInput): void {
  landings.set(input.epicId, {
    hostId: input.hostId,
    epicId: input.epicId,
    badgeColor: input.badgeColor,
    contact:
      input.contactChatId === null
        ? { kind: "awaiting" }
        : { kind: "known", chatId: input.contactChatId },
    writtenContactChatId: undefined,
  });
  if (input.contactChatId === null) watchSandboxFirstChat(input.epicId);
  void writeFactoryLanding(input.epicId);
}

function settleContact(epicId: string, contact: FactoryContact): void {
  const landing = landings.get(epicId);
  if (landing === undefined || landing.contact.kind !== "awaiting") return;
  landings.set(epicId, { ...landing, contact });
  void writeFactoryLanding(epicId);
}

/**
 * Write what `epicId`'s landing still lacks, one write at a time: a contact
 * learned while the kind is in flight is written after it, so the kind, sent
 * without a contact, cannot clear it.
 */
async function writeFactoryLanding(epicId: string): Promise<void> {
  if (writing.has(epicId)) return;
  writing.add(epicId);
  try {
    for (;;) {
      const landing = landings.get(epicId);
      if (landing === undefined) return;
      const contactChatId =
        landing.contact.kind === "known" ? landing.contact.chatId : null;
      if (landing.writtenContactChatId === contactChatId) {
        if (landing.contact.kind !== "awaiting") landings.delete(epicId);
        return;
      }
      const outcome = await writeFactoryKind(landing, contactChatId);
      if (outcome === "failed") offerFactoryRetry(epicId);
      if (outcome !== "written") return;
      toast.dismiss(retryToastId(epicId));
      const current = landings.get(epicId);
      if (current === undefined) return;
      landings.set(epicId, { ...current, writtenContactChatId: contactChatId });
    }
  } finally {
    writing.delete(epicId);
  }
}

/** Sent from outside any component: the draft that sent the task is gone. */
async function writeFactoryKind(
  landing: FactoryLanding,
  contactChatId: string | null,
): Promise<"written" | "failed" | "silent"> {
  const deadline = Date.now() + CLOUD_HOME_WAIT_MS;
  for (let attempt = 0; ; attempt += 1) {
    const client = resolveNamedHostClient(
      getHostBindingSnapshot(),
      landing.hostId,
    );
    if (client === null) return "failed";
    try {
      await client.request("epic.setTaskKind", {
        epicId: landing.epicId,
        kind: "factory",
        badgeColor: landing.badgeColor,
        contactChatId,
      });
      invalidateTaskListsAfterKindChange(queryClient, landing.epicId);
      return "written";
    } catch (caught) {
      const error = toHostRpcError(caught, "epic.setTaskKind");
      if (isSilentHostError(error)) return "silent";
      if (error.code !== "E_INVALID_ARGUMENT" || Date.now() >= deadline) {
        return "failed";
      }
      await delay(
        Math.min(
          CLOUD_HOME_RETRY_MAX_MS,
          CLOUD_HOME_RETRY_FIRST_MS * 2 ** attempt,
        ),
      );
    }
  }
}

function retryToastId(epicId: string): string {
  return `factory-kind:${epicId}`;
}

function offerFactoryRetry(epicId: string): void {
  toast.error(FACTORY_KIND_FAILED, {
    id: retryToastId(epicId),
    action: {
      label: "Try again",
      onClick: () => {
        void writeFactoryLanding(epicId);
      },
    },
  });
}

/**
 * The contact of a factory whose first agent starts on a sandbox: the chat
 * the sandbox accepted for its first message. A message given back, or never
 * delivered, leaves the factory with no contact.
 */
function watchSandboxFirstChat(epicId: string): void {
  const read = (): FactoryContact => {
    const send = Object.values(
      usePendingSandboxSendStore.getState().sends,
    ).find(
      (candidate) =>
        candidate.epicId === epicId && candidate.request.kind === "chat",
    );
    if (send === undefined) return { kind: "none" };
    if (send.delivery === null) return { kind: "awaiting" };
    return { kind: "known", chatId: send.delivery.chatId };
  };
  const first = read();
  if (first.kind !== "awaiting") {
    settleContact(epicId, first);
    return;
  }
  const unsubscribe = usePendingSandboxSendStore.subscribe(() => {
    const contact = read();
    if (contact.kind === "awaiting") return;
    unsubscribe();
    settleContact(epicId, contact);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}
