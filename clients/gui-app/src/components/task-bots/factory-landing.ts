import { useEffect } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { factoryBadgeColorSchema } from "@traycer/protocol/host/epic/task-kind";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { TaskListBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { invalidateTaskListsAfterKindChange } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { isSilentHostError } from "@/lib/host-error-toast";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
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

/**
 * How long a landing a reload interrupted is still finished when its task
 * next opens. An older one is dropped: its task stays a task.
 */
const LANDING_RESUME_MS = 24 * 60 * 60_000;

const factoryContactSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("known"), chatId: z.string() }),
  /** Its first agent is still being started on a sandbox. */
  z.object({ kind: z.literal("awaiting") }),
  z.object({ kind: z.literal("none") }),
]);

type FactoryContact = z.infer<typeof factoryContactSchema>;

/**
 * A new factory's kind, colour and contact, still to be written on the task
 * it was created as. Kept by task id until every part is written, so Try
 * again writes what is still missing on that same task and never creates or
 * sends anything again; kept on this device, so a reload finishes it.
 */
const factoryLandingSchema = z.object({
  hostId: z.string(),
  epicId: z.string(),
  badgeColor: factoryBadgeColorSchema.nullable(),
  contact: factoryContactSchema,
  /** What the last written kind carried; `null` before any was written. */
  written: z.object({ contactChatId: z.string().nullable() }).nullable(),
  landedAt: z.number(),
});

type FactoryLanding = z.infer<typeof factoryLandingSchema>;

interface FactoryLandingState {
  readonly byEpicId: Readonly<Record<string, FactoryLanding>>;
}

const FACTORY_LANDINGS_PERSIST_KEY = persistKey(STORE_KEYS.factoryLandings);

const useFactoryLandingStore = create<FactoryLandingState>()(
  persist(() => ({ byEpicId: {} }), {
    ...basePersistOptions(FACTORY_LANDINGS_PERSIST_KEY),
    storage: createJSONStorage(() => localStorage),
    merge: (persisted, current) => ({
      ...current,
      byEpicId: readPersistedLandings(persisted),
    }),
  }),
);

installCrossWindowRehydrate(
  useFactoryLandingStore,
  FACTORY_LANDINGS_PERSIST_KEY,
);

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

const writing = new Set<string>();
/** The landings this window has written or resumed, which a task's opening leaves alone. */
const driven = new Set<string>();

/** Make the task `input.epicId` was created as a factory. */
export function landFactory(input: FactoryLandingInput): void {
  driven.add(input.epicId);
  setLanding({
    hostId: input.hostId,
    epicId: input.epicId,
    badgeColor: input.badgeColor,
    contact:
      input.contactChatId === null
        ? { kind: "awaiting" }
        : { kind: "known", chatId: input.contactChatId },
    written: null,
    landedAt: Date.now(),
  });
  if (input.contactChatId === null) watchContact(input.epicId);
  void writeFactoryLanding(input.epicId);
}

/**
 * While task `epicId` is open: finish the landing a reload interrupted, once
 * per window.
 */
export function useResumedFactoryLanding(epicId: string): void {
  useEffect(() => {
    if (driven.has(epicId)) return;
    const landing = readLanding(epicId);
    if (landing === null) return;
    driven.add(epicId);
    if (Date.now() - landing.landedAt > LANDING_RESUME_MS) {
      deleteLanding(epicId);
      return;
    }
    if (landing.contact.kind === "awaiting") watchContact(epicId);
    void writeFactoryLanding(epicId);
  }, [epicId]);
}

function watchContact(epicId: string): void {
  whenSandboxFirstChat(epicId, (chatId) => {
    settleContact(
      epicId,
      chatId === null ? { kind: "none" } : { kind: "known", chatId },
    );
  });
}

function settleContact(epicId: string, contact: FactoryContact): void {
  const landing = readLanding(epicId);
  if (landing === null || landing.contact.kind !== "awaiting") return;
  setLanding({ ...landing, contact });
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
      const landing = readLanding(epicId);
      if (landing === null) return;
      const contactChatId =
        landing.contact.kind === "known" ? landing.contact.chatId : null;
      if (
        landing.written !== null &&
        landing.written.contactChatId === contactChatId
      ) {
        if (landing.contact.kind !== "awaiting") deleteLanding(epicId);
        return;
      }
      const outcome = await writeFactoryKind(landing, contactChatId);
      if (outcome === "failed") offerFactoryRetry(epicId);
      if (outcome !== "written") return;
      toast.dismiss(retryToastId(epicId));
      const current = readLanding(epicId);
      if (current === null) return;
      setLanding({ ...current, written: { contactChatId } });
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
 * Hand `then` the chat a sandbox accepted for task `epicId`'s first message,
 * once it has one; `null` when that message was given back or never
 * delivered.
 */
export function whenSandboxFirstChat(
  epicId: string,
  then: (chatId: string | null) => void,
): void {
  const settle = (): boolean => {
    const first = readSandboxFirstChat(epicId);
    if (first.kind === "awaiting") return false;
    then(first.kind === "known" ? first.chatId : null);
    return true;
  };
  if (settle()) return;
  const unsubscribe = usePendingSandboxSendStore.subscribe(() => {
    if (settle()) unsubscribe();
  });
}

function readSandboxFirstChat(epicId: string): FactoryContact {
  const send = Object.values(usePendingSandboxSendStore.getState().sends).find(
    (candidate) =>
      candidate.epicId === epicId && candidate.request.kind === "chat",
  );
  if (send === undefined) return { kind: "none" };
  if (send.delivery === null) return { kind: "awaiting" };
  return { kind: "known", chatId: send.delivery.chatId };
}

function readLanding(epicId: string): FactoryLanding | null {
  const byEpicId = useFactoryLandingStore.getState().byEpicId;
  return Object.hasOwn(byEpicId, epicId) ? byEpicId[epicId] : null;
}

function setLanding(landing: FactoryLanding): void {
  useFactoryLandingStore.setState((state) => ({
    byEpicId: { ...state.byEpicId, [landing.epicId]: landing },
  }));
}

function deleteLanding(epicId: string): void {
  useFactoryLandingStore.setState((state) => ({
    byEpicId: Object.fromEntries(
      Object.entries(state.byEpicId).filter(([id]) => id !== epicId),
    ),
  }));
}

function readPersistedLandings(
  persisted: unknown,
): Readonly<Record<string, FactoryLanding>> {
  if (typeof persisted !== "object" || persisted === null) return {};
  const byEpicId: unknown = Reflect.get(persisted, "byEpicId");
  if (typeof byEpicId !== "object" || byEpicId === null) return {};
  const pairs: ReadonlyArray<[string, unknown]> = Object.entries(byEpicId);
  const landings: Record<string, FactoryLanding> = {};
  for (const [epicId, value] of pairs) {
    const parsed = factoryLandingSchema.safeParse(value);
    if (parsed.success && parsed.data.epicId === epicId) {
      landings[epicId] = parsed.data;
    }
  }
  return landings;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}
