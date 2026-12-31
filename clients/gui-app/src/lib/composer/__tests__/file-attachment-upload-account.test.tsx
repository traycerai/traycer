import "../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import * as writePressModule from "@/hooks/use-write-press";
import { useWritePress, type WritePress } from "@/hooks/use-write-press";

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
  uniqueFile,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
let signIn: RealSignInBinding | null = null;

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: toasts.error,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  toasts.error.mockClear();
  signIn?.dispose();
  signIn = null;
  useAuthStore.getState().setSignedOut();
});

/** The upload's real host mutation over the real client, with each call counted. */
function mountPut(
  host: AccountHost,
  binding: RealSignInBinding,
): Mock<PutFileBlob> {
  const view = renderHook(() => usePutFileBlob(useDraftsPutFileBlob()), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <HostRuntimeContext.Provider
        value={{ ...binding.binding, hostClient: host.spine }}
      >
        <QueryClientProvider client={host.queryClient}>
          {children}
        </QueryClientProvider>
      </HostRuntimeContext.Provider>
    ),
  });
  return vi.fn<PutFileBlob>((variables) => view.result.current(variables));
}

function mountAttachmentPress(
  host: AccountHost,
  binding: RealSignInBinding,
): WritePress {
  const view = renderHook(() => useWritePress(), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <HostRuntimeContext.Provider
        value={{ ...binding.binding, hostClient: host.spine }}
      >
        {children}
      </HostRuntimeContext.Provider>
    ),
  });
  return view.result.current();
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
      destination: {
        target: { hostId: host.hostId, client: host.client },
        awaitsUpload: true,
      },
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
  it("does not apply a failure when sign-out occurs as the upload answer is consumed", async () => {
    const host = createAccountHost({ "drafts.putBlob": () => ({ ok: true }) });
    const realSignIn = await createRealSignInBinding();
    signIn = realSignIn;
    host.signIn("user-a");
    const press = mountAttachmentPress(host, realSignIn);
    const signedOut = Promise.withResolvers<boolean>();
    const put = vi.fn<PutFileBlob>().mockResolvedValue({
      get ok(): false {
        void realSignIn.auth.signOut().then(signedOut.resolve);
        return false;
      },
      reason: "digest-mismatch",
    });
    const { id, settle } = await attach(
      host,
      uniqueFile("answer.txt"),
      put,
      press,
    );
    await waitFor(() => {
      expect(readFileAttachmentUploadStatus(id)).toBe("cancelled");
    });
    expect(await signedOut.promise).toBe(true);
    expect(put).toHaveBeenCalledOnce();
    expect(settle).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("does not insert a file whose initial read finishes after the press ends", async () => {
    const host = createAccountHost({ "drafts.putBlob": () => ({ ok: true }) });
    const realSignIn = await createRealSignInBinding();
    signIn = realSignIn;
    host.signIn("user-a");
    const put = mountPut(host, realSignIn);
    const press = mountAttachmentPress(host, realSignIn);
    const file = uniqueFile("reading.txt");
    const originalRead = file.arrayBuffer.bind(file);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => {
        started.resolve();
        await release.promise;
        return originalRead();
      },
    });
    const insert = vi.fn(() => "inserted" as const);
    const settle = recordingSettle();
    const result = attachFileAttachment({
      file,
      destination: {
        target: { hostId: host.hostId, client: host.client },
        awaitsUpload: true,
      },
      press,
      put,
      insert,
      settle,
    });
    try {
      await started.promise;
      await act(async () => {
        await realSignIn.switchTo("user-b");
        host.signIn("user-b");
      });
    } finally {
      release.resolve();
    }
    await expect(result).resolves.toBe("dropped");
    expect(insert).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(host.sent()).toEqual([]);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("makes no put when the account changes while the file is read, and ends cancelled", async () => {
    const host = createAccountHost({ "drafts.putBlob": () => ({ ok: true }) });
    const realSignIn = await createRealSignInBinding();
    signIn = realSignIn;
    host.signIn("user-a");
    const put = mountPut(host, realSignIn);
    const press = mountAttachmentPress(host, realSignIn);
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
    const { id, settle } = await attach(host, file, put, press);
    await rereading.promise;

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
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
    const realSignIn = await createRealSignInBinding();
    signIn = realSignIn;
    host.signIn("user-a");
    const capturedPresses: WritePress[] = [];
    const useWritePress = writePressModule.useWritePress;
    vi.spyOn(writePressModule, "useWritePress").mockImplementation(() => {
      const take = useWritePress();
      return () => {
        const press = take();
        capturedPresses.push(press);
        return press;
      };
    });
    const put = mountPut(host, realSignIn);
    const press = mountAttachmentPress(host, realSignIn);
    // Offline pauses the mutation: the put is called now and executes later.
    onlineManager.setOnline(false);
    const { id, settle } = await attach(
      host,
      uniqueFile("held.txt"),
      put,
      press,
    );
    await waitFor(() => {
      expect(
        host.queryClient
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state.isPaused),
      ).toEqual([true]);
    });
    expect(capturedPresses).toHaveLength(2);
    expect(capturedPresses[1]?.signIn).not.toBeNull();

    await act(async () => {
      if (signIn === null) throw new Error("sign-in binding is missing");
      await signIn.switchTo("user-b");
      host.signIn("user-b");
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
