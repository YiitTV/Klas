import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { I18nKey } from "#/i18n/declaration";
import { displayErrorToast } from "#/utils/custom-toast-handlers";
import {
  clearTextContent,
  clearFileInput,
} from "#/components/features/chat/utils/chat-input.utils";
import { useConversationStore } from "#/stores/conversation-store";

const PC_COMMAND = /^\/pc(?:\s|$)/i;
const LOCAL_PHRASES = new Map([
  ["oyunu aç", "oyun"],
  ["cmd aç", "cmd"],
  ["komut istemini aç", "cmd"],
]);

/**
 * Hook for handling chat message submission
 */
export const useChatSubmission = (
  chatInputRef: React.RefObject<HTMLDivElement | null>,
  fileInputRef: React.RefObject<HTMLInputElement | null>,
  smartResize: () => void,
  onSubmit: (message: string) => void,
  resetManualResize?: () => void,
) => {
  const { t } = useTranslation("openhands");
  // Send button click handler
  const handleSubmit = useCallback(() => {
    const message = chatInputRef.current?.innerText || "";
    const trimmedMessage = message.trim();
    const { images, files } = useConversationStore.getState();
    const hasAttachments = images.length > 0 || files.length > 0;

    if (!trimmedMessage && !hasAttachments) {
      return;
    }

    const localAction = window.desktopShell?.localAction;
    const phrase = LOCAL_PHRASES.get(trimmedMessage.toLocaleLowerCase("tr-TR"));
    const localRequest =
      PC_COMMAND.test(trimmedMessage) || (localAction && phrase);
    if (localRequest) {
      if (!localAction || hasAttachments) {
        displayErrorToast(t(I18nKey.KLAS$LOCAL_ONLY));
        return;
      }
      const action = phrase ?? trimmedMessage.replace(PC_COMMAND, "").trim();
      void localAction(action).catch(() =>
        displayErrorToast(t(I18nKey.STATUS$ERROR)),
      );
    } else {
      onSubmit(message);
    }

    // Clear the input
    clearTextContent(chatInputRef.current);
    clearFileInput(fileInputRef.current);
    if (localRequest) {
      chatInputRef.current?.dispatchEvent(
        new Event("input", { bubbles: true }),
      );
    }

    // Reset height and show suggestions again
    smartResize();

    // Reset manual resize state for next message
    resetManualResize?.();
  }, [chatInputRef, fileInputRef, smartResize, onSubmit, resetManualResize, t]);

  // Handle stop button click
  const handleStop = useCallback((onStop?: () => void) => {
    if (onStop) {
      onStop();
    }
  }, []);

  return {
    handleSubmit,
    handleStop,
  };
};
