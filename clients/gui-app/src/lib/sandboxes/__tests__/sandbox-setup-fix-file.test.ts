import "../../../../__tests__/test-browser-apis";
import { afterEach, expect, it, vi } from "vitest";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  docOfFileNodes,
  fileNodeAttrs,
  okPut,
  UNUSED_REQUESTER,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import {
  prepareSetupFixFile,
  setupFixFileBytes,
} from "../sandbox-setup-fix-file";

let signIn: RealSignInBinding | null = null;
afterEach(() => {
  signIn?.dispose();
  signIn = null;
  vi.restoreAllMocks();
});

it("stops the log's upload when its message may no longer go", async () => {
  signIn = await createRealSignInBinding();
  const { auth } = signIn.binding;
  vi.spyOn(auth, "readSandboxSetupBuildLog").mockResolvedValue({
    kind: "ok",
    value: { text: "make test", before: null, detail: null },
  });
  const source = {
    environmentId: "env-1",
    versionId: "version-1",
    buildId: "build-1",
    nodeId: "fix-file",
  };
  const bytes = await setupFixFileBytes(auth, source);
  const attrs = {
    ...fileNodeAttrs({
      hash: await sha256Hex(bytes),
      fileName: "build-log.txt",
    }),
    id: source.nodeId,
    size: bytes.length,
  };
  const put = okPut();
  let current = true;
  await prepareSetupFixFile({
    source,
    content: docOfFileNodes([attrs]),
    auth,
    target: { hostId: "host-1", client: UNUSED_REQUESTER },
    put,
    stillCurrent: () => current,
  });

  const { signal } = put.mock.calls[0][0];
  expect(hostDispatchIsCurrent(signal)).toBe(true);
  current = false;
  expect(hostDispatchIsCurrent(signal)).toBe(false);
});
