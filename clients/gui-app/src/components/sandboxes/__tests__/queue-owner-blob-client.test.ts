import "../../../../__tests__/test-browser-apis";
import { afterEach, expect, it } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  ACCOUNT_A,
  createAccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS } from "@/lib/drafts/draft-blob-transport-budget";
import { useAuthStore } from "@/stores/auth/auth-store";
import { queueOwnerBlobClient } from "../use-early-image-upload";

const SANDBOX = mockLocalHostEntry.hostId;
const TARGET = {
  kind: "existing",
  hostId: SANDBOX,
  sandboxId: "sbx-1",
  name: "build-box",
  configuration: { kind: "personal" },
  verb: "resume",
} as const;

afterEach(() => {
  resetHostDirectoryRows();
  useAuthStore.getState().setSignedOut();
});

it.each([
  { owner: "another", team: { id: "team-1", name: "Team" }, uploads: 0 },
  { owner: "the same", team: null, uploads: 1 },
])(
  "sends a waiting message's image $uploads times to a sandbox with $owner owner",
  async ({ team, uploads }) => {
    const host = createAccountHost({ "drafts.putBlob": () => ({ ok: true }) });
    installHostDirectoryRows([sandboxHostEntry(SANDBOX, null)]);
    const images = queueOwnerBlobClient(host.client, ACCOUNT_A, {
      createdHostId: SANDBOX,
      target: TARGET,
    });
    installHostDirectoryRows([sandboxHostEntry(SANDBOX, team)]);
    await images
      .requestWithOptions(
        "drafts.putBlob",
        { sha256: "a".repeat(64), bytesBase64: "aGk=" },
        {
          signal: undefined,
          responseTimeoutMs: DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS,
          idempotencyKey: null,
          requiredHostMethodVersion: null,
        },
      )
      .catch(() => undefined);
    expect(host.sent()).toHaveLength(uploads);
  },
);
