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
    const handoff =
      localAction &&
      /^@[a-z][a-z0-9_-]{1,23} \/pc ([\p{L}\d_-]{1,40})$/u.exec(
        trimmedMessage,
      )?.[1];
    const localRequest =
      PC_COMMAND.test(trimmedMessage) || (localAction && phrase) || handoff;
    const bot =
      "__KLAS_TEAM__" in window &&
      window.__KLAS_TEAM__ === true &&
      /^@([a-z][a-z0-9_-]{1,23})(?:\s+([\s\S]*))?$/.exec(trimmedMessage);
    if (bot && !handoff) {
      if (hasAttachments || (bot[2]?.length ?? 0) > 2000) {
        displayErrorToast(
          "Bota dosyasız, en fazla 2000 karakterlik bir soru gönderin.",
        );
        return;
      }
      const dialog = document.createElement("dialog");
      dialog.style.cssText =
        "margin:auto;background:#16221b;color:white;padding:24px;border-radius:16px;width:min(520px,92vw);max-height:80vh";
      const output = document.createElement("p");
      output.style.cssText =
        "white-space:pre-wrap;overflow-wrap:anywhere;margin:16px 0";
      output.textContent = "Yanıt bekleniyor…";
      const close = document.createElement("button");
      close.textContent = "Kapat";
      close.onclick = () => dialog.close();
      dialog.onclose = () => dialog.remove();
      dialog.append("@" + bot[1], output, close);
      document.body.append(dialog);
      dialog.showModal();
      void fetch("/hesap/bot", {
        method: "POST",
        body: new URLSearchParams({
          op: "ask",
          name: bot[1],
          question: bot[2] || "",
        }),
      })
        .then((res) => res.json())
        .then(({ result, shortcut }) => {
          output.textContent = result;
          if (
            typeof shortcut === "string" &&
            /^[\p{L}\d_-]{1,40}$/u.test(shortcut)
          ) {
            const launch = document.createElement("button");
            const command = "@" + bot[1] + " /pc " + shortcut;
            launch.textContent = "Masaüstü komutunu kopyala";
            launch.style.marginLeft = "20px";
            launch.onclick = () => {
              void navigator.clipboard
                ?.writeText(command)
                .then(() => {
                  launch.textContent = "Kopyalandı";
                })
                .catch(() => {
                  launch.textContent = command;
                });
            };
            dialog.append(launch);
          }
        })
        .catch(() => {
          output.textContent =
            "Bota ulaşılamadı. Ekip oturumunuzu kontrol edin.";
        });
    } else if (localRequest) {
      if (!localAction || hasAttachments) {
        displayErrorToast(t(I18nKey.KLAS$LOCAL_ONLY));
        return;
      }
      const action =
        handoff ?? phrase ?? trimmedMessage.replace(PC_COMMAND, "").trim();
      void localAction(action).catch(() =>
        displayErrorToast(t(I18nKey.STATUS$ERROR)),
      );
    } else {
      onSubmit(message);
    }

    // Clear the input
    clearTextContent(chatInputRef.current);
    clearFileInput(fileInputRef.current);
    if (localRequest || bot) {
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
