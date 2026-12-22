import { v4 as uuidv4 } from "uuid";
import type {
  SandboxCreateAccepted,
  SandboxCreateRequest,
} from "@traycer/protocol/host/sandbox-control";
import type { StageShape } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";

type Entry =
  | { readonly status: "prepared" }
  | { readonly status: "accepted"; readonly actor: () => boolean }
  | {
      readonly status: "issued";
      readonly selection: string;
      readonly previous: number;
    };

interface Offer {
  readonly owner: string;
  readonly environment: string;
  readonly provider: string;
  readonly allocation: {
    readonly cpus: number;
    readonly memoryMb: number;
    readonly diskMb: number;
  };
  readonly quote: string;
}

// Purchase numbers are consecutive because the index and the issue receipt
// are both added by one transaction. Concurrent reviews compete for one
// number, including reviews from two different windows.
async function purchases(selection: string): Promise<number> {
  const db = await openReceipts();
  try {
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction("receipts", "readonly");
      const read = tx
        .objectStore("receipts")
        .count(
          IDBKeyRange.bound(
            [selection, "purchase", 0],
            [selection, "purchase", Number.MAX_SAFE_INTEGER],
          ),
        );
      tx.onabort = () => reject(new Error("Receipt unavailable."));
      tx.oncomplete = () => resolve(read.result);
    });
  } finally {
    db.close();
  }
}

async function digest(value: object): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

// A strict add is the claim. Never open or reconstruct a send from an old receipt.
// Store commitments only. A closed or blocked database cannot authorize dispatch.
function openReceipts(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("sandbox-create-receipts", 1);
    let blocked = false;
    open.onupgradeneeded = () => open.result.createObjectStore("receipts");
    open.onblocked = () => {
      blocked = true;
      reject(new Error("Receipt unavailable."));
    };
    open.onerror = () => reject(new Error("Receipt unavailable."));
    open.onsuccess = () =>
      blocked ? open.result.close() : resolve(open.result);
  });
}

async function append(key: string, entry: Entry, value: string): Promise<void> {
  const db = await openReceipts();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("receipts", "readwrite", {
        durability: "strict",
      });
      if (tx.durability !== "strict") {
        tx.abort();
        reject(new Error("Receipt unavailable."));
        return;
      }
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error("Receipt not saved."));
      const store = tx.objectStore("receipts");
      if (entry.status === "issued") {
        store.add(key, [entry.selection, "purchase", entry.previous]);
      }
      if (entry.status === "accepted" && !entry.actor()) {
        tx.abort();
        return;
      }
      const write = store.add(value, [key, entry.status]);
      if (entry.status === "accepted") {
        write.onsuccess = () => {
          if (!entry.actor()) tx.abort();
        };
      }
    });
  } finally {
    db.close();
  }
}

export interface CreateReview {
  readonly request: SandboxCreateRequest;
  readonly reference: string;
  readonly quote: string;
  readonly submit: (
    request: SandboxCreateRequest,
    send: () => Promise<SandboxCreateAccepted>,
  ) => Promise<SandboxCreateAccepted>;
}

function matchesSettings(
  row: SandboxCreateAccepted["sandbox"],
  request: SandboxCreateRequest,
  offer: Offer,
): boolean {
  const { provider, allocation } = offer;
  return !(
    row.provider !== provider ||
    row.os !== request.os ||
    row.region !== request.region ||
    row.displayName !== request.displayName ||
    row.cpus !== allocation.cpus ||
    row.memoryMb !== allocation.memoryMb ||
    row.diskMb !== allocation.diskMb ||
    row.idleMinutes !== request.idleMinutes ||
    row.destroyAfterRestingMinutes !==
      (request.destroyAfterRestingMinutes === 0
        ? null
        : request.destroyAfterRestingMinutes) ||
    row.burst !== request.burst
  );
}

// The reference originates in the app. There is no import or resend path.
export async function preparePersonalCreate(
  offer: Offer,
  target: { readonly name: string; readonly shape: StageShape },
  acknowledged: number,
  continuity: {
    readonly actor: () => boolean;
    readonly selected: () => boolean;
  },
): Promise<CreateReview | number> {
  const { name, shape } = target;
  const { owner, environment, allocation, provider, quote } = offer;
  const requireActor = () => {
    if (!continuity.actor()) throw new Error("Review the sandbox again.");
  };
  const requireCurrent = () => {
    requireActor();
    if (!continuity.selected()) throw new Error("Review the sandbox again.");
  };
  requireCurrent();
  if (!owner || !environment || !name.trim() || !quote.trim())
    throw new Error("Review unavailable.");
  // A different reference, remount or price update is not another purchase.
  const selection = await digest([
    owner,
    environment,
    name,
    shape.os,
    shape.region,
    allocation.cpus,
    allocation.memoryMb,
    allocation.diskMb,
    shape.idleMinutes,
    shape.destroyAfterRestingMinutes ?? 0,
  ]);
  const previous = await purchases(selection);
  requireCurrent();
  if (previous !== acknowledged) {
    if (!previous) throw new Error("Receipt unavailable.");
    return previous;
  }
  const reference = uuidv4();
  const request = Object.freeze(
    stagedSandboxCreateRequest(shape, name, null, null, reference),
  );
  const key = await digest([owner, reference]);
  const commitment = await digest([
    key,
    request,
    quote,
    selection,
    previous,
    provider,
  ]);
  requireCurrent();
  await append(key, { status: "prepared" }, commitment);
  requireCurrent();
  let spent = false;
  const review: CreateReview = {
    request,
    reference,
    quote,
    async submit(candidate, send) {
      if (spent || candidate !== request)
        throw new Error("Review unavailable.");
      spent = true;
      requireCurrent();
      await append(key, { status: "issued", selection, previous }, commitment);
      requireCurrent();
      const accepted = await send();
      // The picker can close while the server answers. Only the original
      // sign-in can accept the answer for this already issued request.
      requireActor();
      const row = accepted.sandbox;
      if (
        !accepted.sandboxId ||
        !accepted.hostId ||
        row.id !== accepted.sandboxId ||
        row.hostId !== accepted.hostId ||
        row.environmentId !== environment ||
        !matchesSettings(row, request, offer) ||
        row.wakePayer !== null ||
        row.createdBy !== null ||
        row.createdByTaskId !== null ||
        row.createdByAgentId !== null ||
        row.createdByHostId !== null ||
        row.setupBuild !== false ||
        row.kind !== "agent"
      ) {
        throw new Error("Check Sandboxes before starting another.");
      }
      const receipt = await digest([
        commitment,
        row.environmentId,
        row.id,
        row.hostId,
      ]);
      requireActor();
      await append(
        key,
        { status: "accepted", actor: continuity.actor },
        receipt,
      );
      requireActor();
      return accepted;
    },
  };
  return Object.freeze(review);
}

// A reference can verify a returned row but can never supply a Create key.
export async function matchesReviewedCreate(
  owner: string,
  reference: string,
  row: Pick<
    SandboxCreateAccepted["sandbox"],
    "environmentId" | "id" | "hostId"
  >,
): Promise<boolean> {
  if (
    !owner ||
    !row.environmentId ||
    !row.id ||
    !row.hostId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      reference,
    )
  )
    return false;
  const key = await digest([owner, reference]);
  const db = await openReceipts();
  try {
    const [prepared, issued, accepted] = await new Promise<unknown[]>(
      (resolve, reject) => {
        const tx = db.transaction("receipts", "readonly");
        const reads = ["prepared", "issued", "accepted"].map((phase) =>
          tx.objectStore("receipts").get([key, phase]),
        );
        tx.onabort = () => reject(new Error("Receipt unavailable."));
        tx.oncomplete = () =>
          resolve(reads.map((entry): unknown => entry.result));
      },
    );
    return (
      typeof prepared === "string" &&
      /^[0-9a-f]{64}$/.test(prepared) &&
      prepared === issued &&
      accepted ===
        (await digest([prepared, row.environmentId, row.id, row.hostId]))
    );
  } finally {
    db.close();
  }
}
