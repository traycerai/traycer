import type { ReactNode } from "react";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import {
  COURIER_SCOPE,
  MARKS,
} from "@/components/chat/__tests__/chat-message-user-body-fixtures";

export function Conversation(props: {
  readonly bubbles: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <CourierSkinContext value={props.bubbles}>
      <CourierChatScopeContext value={COURIER_SCOPE}>
        {props.children}
      </CourierChatScopeContext>
    </CourierSkinContext>
  );
}

export function Stamped(props: {
  readonly bubbles: boolean;
  readonly hidden: boolean;
  readonly message: ChatMessageModel;
}): ReactNode {
  return (
    <LayoutOverrideContext
      value={
        props.hidden ? { values: { timestamps: { shown: "hidden" } } } : {}
      }
    >
      <CourierThreadContext value={MARKS}>
        <Conversation bubbles={props.bubbles}>
          <UserMessageBody actions={null} message={props.message} />
        </Conversation>
      </CourierThreadContext>
    </LayoutOverrideContext>
  );
}
