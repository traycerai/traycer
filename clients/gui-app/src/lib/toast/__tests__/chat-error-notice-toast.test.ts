import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_NOT_CHECKED_CODE,
  OTHER_PERSON_IN_CUT_CODE,
  type ChatErrorNotice,
} from "@traycer/protocol/host/agent/gui/subscribe";

import { TOO_MANY_ATTACHMENTS_CODE } from "@traycer/protocol/common/file-attachment";
import {
  CHAT_ACTION_REPORT_CONTEXT,
  showErrorNoticeToast,
} from "@/lib/toast/chat-error-notice-toast";
import {
  CHAT_POWERS_NOTICE,
  UNCHECKED_REPORT_CONTEXT,
} from "@/lib/bots-in-tasks/chat-powers";

const mocks = vi.hoisted(() => ({
  warning: vi.fn(),
  reportableError: vi.fn(),
  reportableWarning: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { warning: mocks.warning }),
}));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: mocks.reportableError,
  reportableWarningToast: mocks.reportableWarning,
  createRetainingReportAction: vi.fn(),
}));

function notice(overrides: Partial<ChatErrorNotice>): ChatErrorNotice {
  return {
    code: TOO_MANY_ATTACHMENTS_CODE,
    message: "This message has 21 files; a message can carry up to 20.",
    severity: "error",
    clientActionId: null,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.warning.mockClear();
  mocks.reportableError.mockClear();
  mocks.reportableWarning.mockClear();
});

describe("showErrorNoticeToast for TOO_MANY_ATTACHMENTS", () => {
  it.each(["error", "warning"] as const)(
    "a %s notice is a plain warning carrying the host's text, with no report offer",
    (severity) => {
      showErrorNoticeToast(notice({ severity }), false);

      expect(mocks.warning).toHaveBeenCalledWith("Too many files attached", {
        description: "This message has 21 files; a message can carry up to 20.",
      });
      expect(mocks.reportableError).not.toHaveBeenCalled();
      expect(mocks.reportableWarning).not.toHaveBeenCalled();
    },
  );

  it("any other error notice still offers to report", () => {
    showErrorNoticeToast(notice({ code: "SOMETHING_ELSE" }), false);

    expect(mocks.reportableError).toHaveBeenCalledTimes(1);
    expect(mocks.warning).not.toHaveBeenCalled();
  });
});

describe("showErrorNoticeToast for a chat its host could not check", () => {
  it("says the host's sentence and reports it as a chat that could not be checked", () => {
    showErrorNoticeToast(
      notice({
        code: CHAT_NOT_CHECKED_CODE,
        message: CHAT_POWERS_NOTICE.unchecked,
        severity: "warning",
        clientActionId: "action-1",
      }),
      false,
    );

    expect(mocks.reportableWarning).toHaveBeenCalledWith(
      CHAT_POWERS_NOTICE.unchecked,
      undefined,
      UNCHECKED_REPORT_CONTEXT,
    );
  });

  it("reports any other refusal as an agent action", () => {
    showErrorNoticeToast(
      notice({ code: "CHAT_BEING_UPDATED", severity: "warning" }),
      false,
    );

    expect(mocks.reportableWarning).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      CHAT_ACTION_REPORT_CONTEXT,
    );
  });
});

describe("showErrorNoticeToast for a change across another person's message", () => {
  const SENTENCE =
    "Someone else has written after this message, so it can no longer be edited.";

  it.each(["error", "warning"] as const)(
    "a %s notice is the host's sentence as a plain warning, with no report offer",
    (severity) => {
      showErrorNoticeToast(
        notice({ code: OTHER_PERSON_IN_CUT_CODE, message: SENTENCE, severity }),
        false,
      );

      expect(mocks.warning).toHaveBeenCalledTimes(1);
      expect(mocks.warning).toHaveBeenCalledWith(SENTENCE);
      expect(mocks.reportableError).not.toHaveBeenCalled();
      expect(mocks.reportableWarning).not.toHaveBeenCalled();
    },
  );
});
