import { useEffect, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  BotAvatarPublisherContext,
  restoreBotAvatars,
  type BotAvatarPublisher,
} from "@/hooks/bot-connectors/bot-avatar-sync";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";

/**
 * The avatar wire below it; null sends nothing. Resumes the signed-in
 * person's bot pictures kept from an earlier run.
 */
export function BotAvatarPublisherProvider(props: {
  readonly publisher: BotAvatarPublisher | null;
  readonly children: ReactNode;
}): ReactNode {
  const { publisher } = props;
  const { client, signIn } = useBotConnectorViewer();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (publisher === null) return;
    restoreBotAvatars(publisher, queryClient, { client, signIn });
  }, [publisher, client, signIn, queryClient]);
  return (
    <BotAvatarPublisherContext value={publisher}>
      {props.children}
    </BotAvatarPublisherContext>
  );
}
