import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { v4 as uuidv4 } from "uuid";
import { createStore } from "zustand/vanilla";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftSubmissionAttempt } from "./draft-runtime-registry";

export interface PendingTaskView {
  readonly content: JsonContent;
  readonly hostId: string;
  readonly failed: boolean;
  readonly imageError?: string;
  readonly uploading: ReadonlySet<string>;
  readonly queued: readonly {
    readonly text: string;
    readonly messageId: string;
    readonly clientActionId: string;
  }[];
  readonly input: string;
}

interface LaunchIds {
  readonly epicId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly clientActionId: string;
}

// Only visible task transitions are indexed. A sidebar read must never
// hydrate an inactive draft or subscribe to its editor.
export const pendingTasks = createStore<ReadonlyMap<string, PendingTask>>(
  () => new Map(),
);

/**
 * The tab can show its task before a host has a record to subscribe to.
 * Keep the original draft and its writer alive until guarded consumption.
 * A new runtime (including after an account change) inherits nothing.
 */
export class PendingTask {
  readonly view = createStore<PendingTaskView | null>(() => null);
  private attempt: DraftSubmissionAttempt | null = null;
  private ids: LaunchIds | null = null;
  private retained: PendingTaskView | null = null;
  private retryPress: (() => void) | null = null;

  constructor(private readonly draftId: string) {}

  private hide(): void {
    if (pendingTasks.getState().get(this.draftId) === this) {
      const next = new Map(pendingTasks.getState());
      next.delete(this.draftId);
      pendingTasks.setState(next, true);
    }
    this.view.setState(null, true);
    this.ids = null;
  }

  registerRetry(retry: () => void): () => void {
    this.retryPress = retry;
    return () => {
      if (this.retryPress === retry) this.retryPress = null;
    };
  }

  retry(): void {
    if (this.view.getState()?.failed === true) this.retryPress?.();
  }

  begin(content: JsonContent, hostId: string): void {
    const previous = this.view.getState() ?? this.retained;
    this.retained = null;
    const sameHost = previous?.hostId === hostId;
    if (!sameHost) this.ids = null;
    this.view.setState(
      {
        content,
        hostId,
        failed: false,
        uploading: new Set<string>(),
        queued: sameHost ? previous.queued : [],
        input: sameHost ? previous.input : "",
      },
      true,
    );
    pendingTasks.setState(
      new Map(pendingTasks.getState()).set(this.draftId, this),
      true,
    );
  }

  attach(attempt: DraftSubmissionAttempt, hostId: string): void {
    const view = this.view.getState();
    if (view === null || view.hostId !== hostId) return;
    this.attempt = attempt;
    this.view.setState({ content: attempt.content });
  }

  markUploads(
    attempt: DraftSubmissionAttempt,
    hashes: readonly string[],
  ): void {
    if (this.attempt === attempt)
      this.view.setState({ uploading: new Set(hashes) });
  }

  launch(attempt: DraftSubmissionAttempt, create: () => LaunchIds): LaunchIds {
    if (this.attempt !== attempt) return create();
    this.ids ??= create();
    return this.ids;
  }

  missingImages(
    attempt: DraftSubmissionAttempt,
    hashes: readonly string[],
  ): void {
    if (this.attempt !== attempt) return;
    const index = collectImageAtoms(attempt.content).findIndex(
      (atom) => atom.hash === hashes[0],
    );
    const imageError =
      hashes.length === 1 && index >= 0
        ? `Image ${String(index + 1)} couldn’t upload.`
        : "Some images couldn’t upload.";
    this.view.setState({ imageError });
  }

  refused(attempt: DraftSubmissionAttempt, kind: string): void {
    if (this.attempt !== attempt) return;
    // A definite store refusal is cached by id, unlike a lost reply.
    if (kind === "local-store-unavailable") this.ids = null;
    if (kind === "missing-attachment-bytes")
      this.view.setState({ imageError: "Couldn’t deliver the images." });
  }

  finish(attempt: DraftSubmissionAttempt): void {
    if (this.attempt !== attempt) return;
    this.attempt = null;
    if (attempt.abortController.signal.aborted) {
      this.edit();
      return;
    }
    this.view.setState({ failed: true, uploading: new Set<string>() });
  }

  cancelAdmission(): void {
    if (this.attempt === null && this.view.getState()?.failed === false)
      this.edit();
  }

  edit(): void {
    this.retained = this.view.getState();
    this.hide();
  }

  landed(attempt: DraftSubmissionAttempt): PendingTaskView | null {
    if (this.attempt !== attempt) return null;
    this.attempt = null;
    const view = this.view.getState();
    this.hide();
    return view;
  }

  type(input: string): void {
    if (this.view.getState() !== null) this.view.setState({ input });
  }

  enqueue(): void {
    const view = this.view.getState();
    if (view === null || view.input.trim() === "") return;
    this.view.setState({
      queued: [
        ...view.queued,
        { text: view.input, messageId: uuidv4(), clientActionId: uuidv4() },
      ],
      input: "",
    });
  }
}
