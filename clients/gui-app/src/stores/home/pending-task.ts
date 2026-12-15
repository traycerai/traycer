import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { NewChatLaunch } from "@/lib/epics/new-chat-prestart";
import type { EpicExistenceVerdict } from "@/lib/epics/epic-existence-poll";
import type { HostRpcRegistry } from "@/lib/host";
import { sameDraftHostContent } from "./landing-draft-content";
import type { TaskFollowUp } from "@/stores/epics/initial-chat-handoff-store";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { v4 as uuidv4 } from "uuid";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { DraftSubmissionAttempt } from "./draft-runtime-registry";

interface OpeningToolbar {
  readonly detailed: boolean;
  readonly model: string;
  readonly host: string;
  readonly folder: string | undefined;
}

export interface PendingTaskView {
  readonly toolbar: OpeningToolbar;
  readonly expansion: StoreApi<boolean>;
  readonly sentAt: number;
  readonly content: JsonContent;
  readonly hostId: string;
  readonly failed: boolean;
  readonly imageError?: string;
  readonly deliveryError?: string;
  readonly uploading: ReadonlySet<string>;
  readonly queued: readonly TaskFollowUp[];
  readonly input: string;
}

type CreateRequest = RequestOfMethod<HostRpcRegistry, "epic.create">;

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
  private billing: AccountContext | null = null;
  private issued: {
    readonly request: CreateRequest;
    readonly check: () => Promise<EpicExistenceVerdict>;
    readonly launch: NewChatLaunch;
    readonly content: JsonContent;
    readonly hostId: string;
  } | null = null;
  private retryPress: (() => void) | null = null;

  constructor(
    private readonly draftId: string,
    private readonly restoreText: (paragraphs: JsonContent[]) => void,
  ) {}

  private hide(): void {
    if (pendingTasks.getState().get(this.draftId) === this) {
      const next = new Map(pendingTasks.getState());
      next.delete(this.draftId);
      pendingTasks.setState(next, true);
    }
    this.view.setState(null, true);
  }

  registerRetry(retry: () => void): () => void {
    this.retryPress = retry;
    return () => {
      if (this.retryPress === retry) this.retryPress = null;
    };
  }

  retry(): void {
    if (this.view.getState()?.failed !== true) return;
    if (this.retryPress === null) this.edit();
    else this.retryPress();
  }

  begin(
    content: JsonContent,
    hostId: string,
    account: AccountContext,
    toolbar: OpeningToolbar,
  ): void {
    const previous = this.view.getState();
    this.billing = account;
    this.view.setState(
      {
        content,
        toolbar,
        expansion: previous?.expansion ?? createStore<boolean>(() => false),
        sentAt: previous?.sentAt ?? Date.now(),
        hostId,
        failed: false,
        uploading: new Set<string>(),
        queued: previous?.queued ?? [],
        input: previous?.input ?? "",
      },
      true,
    );
    pendingTasks.setState(
      new Map(pendingTasks.getState()).set(this.draftId, this),
      true,
    );
  }

  /** Before changing the launch, settle any create whose answer was lost. */
  reconcile(
    attempt: DraftSubmissionAttempt,
    launch: NewChatLaunch,
  ): Promise<boolean> | null {
    const issued = this.issued;
    const view = this.view.getState();
    if (issued === null || this.attempt !== attempt || view === null)
      return null;
    if (
      issued.hostId === view.hostId &&
      sameDraftHostContent(issued.content, attempt.content) &&
      jsonValuesEqual(issued.launch, launch)
    )
      return null;

    return issued.check().then((outcome) => {
      if (this.attempt !== attempt || this.issued !== issued) return false;
      if (outcome === "unknown") {
        this.view.setState({
          deliveryError:
            "Couldn’t check the previous task. Reconnect to its computer and retry.",
        });
        return false;
      }
      this.issued = null;
      this.ids = null;
      if (outcome === "absent") return true;
      // The original is open in another tab. The edited draft stays unsent.
      this.edit();
      return false;
    });
  }

  billingFor(
    attempt: DraftSubmissionAttempt,
    current: AccountContext,
  ): AccountContext {
    if (this.attempt !== attempt) return current;
    return (
      this.issued?.request.chat?.initialMessage?.accountContext ??
      this.billing ??
      current
    );
  }

  // Reuse the original wire fields, including timestamps, while each attempt
  // still owns its own request lifetime, admission checks and deadline.
  request(
    attempt: DraftSubmissionAttempt,
    request: CreateRequest,
    launch: NewChatLaunch,
    check: () => Promise<EpicExistenceVerdict>,
  ): CreateRequest {
    const view = this.view.getState();
    if (this.attempt !== attempt || view === null) return request;
    this.issued ??= {
      request,
      launch,
      check,
      content: view.content,
      hostId: view.hostId,
    };
    return this.issued.request;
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
    if (this.issued === null || this.ids === null) this.ids = create();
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
    this.issued = null;
    this.ids = null;
    if (kind === "missing-attachment-bytes")
      this.view.setState({ imageError: "Couldn’t deliver the images." });
  }

  finish(attempt: DraftSubmissionAttempt): void {
    if (this.attempt !== attempt) return;
    this.attempt = null;
    if (this.view.getState() === null) return;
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
    const view = this.view.getState();
    if (view === null) return;
    // Edit hands the words back to the saved draft. They must survive a
    // close, and must never be queued automatically on a different computer.
    const paragraphs = view.queued.flatMap((item) =>
      plainTextParagraphs(item.text),
    );
    if (view.input.length > 0)
      paragraphs.push(...plainTextParagraphs(view.input));
    if (paragraphs.length > 0) this.restoreText(paragraphs);
    this.hide();
  }

  landed(attempt: DraftSubmissionAttempt): PendingTaskView | null {
    if (this.attempt !== attempt) return null;
    this.attempt = null;
    const view = this.view.getState();
    this.ids = null;
    this.issued = null;
    this.billing = null;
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
