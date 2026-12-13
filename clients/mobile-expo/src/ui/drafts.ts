import type { Thread } from "../client";

interface Draft {
  text: string;
  sending: boolean;
  failed: boolean;
}

const empty: Draft = { text: "", sending: false, failed: false };

// A send can finish after the chat has been popped and reopened.
export class Drafts {
  private readonly entries = new Map<string, Draft>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  read(key: string): Draft {
    return this.entries.get(key) ?? empty;
  }

  private write(key: string, draft: Draft) {
    if (!draft.text && !draft.sending) this.entries.delete(key);
    else this.entries.set(key, draft);
    for (const listener of this.listeners) listener();
  }

  edit(key: string, text: string) {
    if (!this.read(key).sending)
      this.write(key, { text, sending: false, failed: false });
  }

  async send(key: string, thread: Thread) {
    const { text, sending } = this.read(key);
    if (sending || !text.trim()) return;
    this.write(key, { text, sending: true, failed: false });
    try {
      await thread.send(text);
      this.write(key, empty);
    } catch {
      this.write(key, { text, sending: false, failed: true });
    }
  }
}
