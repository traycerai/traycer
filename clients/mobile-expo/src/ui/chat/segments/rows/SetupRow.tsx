import { memo } from "react";
import { SetupCards } from "../../../create/sandbox/setup-cards";
import { useTranscript } from "../context";

export const SetupRow = memo(function SetupRow() {
  const { computer, taskId, chat } = useTranscript();
  const hostId = chat.remoteHostId ?? computer.remote?.hostId;
  return hostId === undefined ? null : (
    <SetupCards
      computer={computer}
      hostId={hostId}
      taskId={taskId}
      chatId={chat.id}
    />
  );
});
