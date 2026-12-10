import "../../../../__tests__/test-browser-apis";
import { createElement, type ReactNode } from "react";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";

import {
  useDraftsPutFileBlob,
  usePutFileBlob,
} from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import {
  attachFileAttachment,
  readFileAttachmentUploadStatus,
  type FileNodeSettle,
  type PutFileBlob,
} from "@/lib/composer/file-attachment-upload";
import type { ComposerFileAttachmentAttrs } from "@/lib/composer/file-attachments";
import {
  recordingSettle,
  testWritePress,
  uniqueFile,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  ACCOUNT_B,
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { WritePress } from "@/hooks/use-write-press";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: toasts.error,
}));

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toasts.error.mockClear();
  useAuthStore.getState().setSignedOut();
});

/** The upload's real host mutation over the real client, with each call counted. */
function mountPut(host: AccountHost): Mock<PutFileBlob> {
  const view = renderHook(() => usePutFileBlob(useDraftsPutFileBlob()), {
    wrapper: ({ children }: { readonly children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: host.queryClient },
        children,
      ),
  });
  return vi.fn<PutFileBlob>((variables) => view.result.current(variables));
}

async function attach(
  host: AccountHost,
  file: File,
  put: PutFileBlob,
  press: WritePress,
): Promise<{ readonly id: string; readonly settle: Mock<FileNodeSettle> }> {
  const inserted: ComposerFileAttachmentAttrs[] = [];
  const settle = recordingSettle();
  await act(async () => {
    await attachFileAttachment({
      file,
      target: { hostId: host.hostId, client: host.client },
      press,
      put,
      insert: (attrs) => {
        inserted.push(attrs);
        return "inserted";
      },
      settle,
    });
  });
  const attrs = inserted.at(0);
  if (attrs === undefined) throw new Error("expected the node to be inserted");
  return { id: attrs.id, settle };
}

describe("a file upload across an account change", () => {
  it("makes no put when the account changes while the file is read, and ends cancelled", async () => {
    const host = createAccountHost({ "drafts.putBlob": () => ({ ok: true }) });
    const put = mountPut(host);
    const writePress = testWritePress();
    const file = uniqueFile("notes.txt");
    const read = file.arrayBuffer.bind(file);
    const rereading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let reads = 0;
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => {
        reads += 1;
        // The first read is the pick's hash; the second is the upload's.
        if (reads === 2) {
          rereading.resolve();
          await release.promise;
        }
        return read();
      },
    });
    const { id, settle } = await attach(host, file, put, writePress.press);
    await rereading.promise;

    act(() => {
      host.signIn(ACCOUNT_B);
      writePress.end();
    });
    release.resolve();

    await waitFor(() => {
      expect(readFileAttachmentUploadStatus(id)).toBe("cancelled");
    });
    expect(put).not.toHaveBeenCalled();
    expect(host.sent()).toEqual([]);
    expect(settle).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("refuses a put the mutation layer held back until after the account changed", async () => {
    const host = createAccountHost({ "drafts.putBlob": () => ({ ok: true }) });
    const put = mountPut(host);
    const writePress = testWritePress();
    // Offline pauses the mutation: the put is called now and executes later.
    onlineManager.setOnline(false);
    const { id, settle } = await attach(
      host,
      uniqueFile("held.txt"),
      put,
      writePress.press,
    );
    await waitFor(() => {
      expect(
        host.queryClient
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state.isPaused),
      ).toEqual([true]);
    });

    act(() => {
      host.signIn(ACCOUNT_B);
      writePress.end();
    });
    act(() => {
      onlineManager.setOnline(true);
    });

    await waitFor(() => {
      expect(readFileAttachmentUploadStatus(id)).toBe("cancelled");
    });
    expect(put).toHaveBeenCalledTimes(1);
    expect(host.sent()).toEqual([]);
    expect(settle).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });
});
