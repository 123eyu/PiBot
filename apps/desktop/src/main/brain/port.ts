import { type Port, PortCancelMessageSchema } from "@pibot/protocol";
import type { MessagePortMain } from "electron";

export function mainPort(port: MessagePortMain): Port {
  let cancel: ((id: string) => void) | undefined;
  return {
    onRequestCancel(listener) {
      cancel = listener;
      return () => {
        cancel = undefined;
      };
    },
    post: (message) => port.postMessage(message),
    onMessage(listener) {
      const receive = ({ data }: { data: unknown }) => {
        if (data && typeof data === "object" && "$pibot" in data) {
          const frame = PortCancelMessageSchema.safeParse(data);
          if (frame.success) cancel?.(frame.data.id);
          return;
        }
        listener(data);
      };
      port.on("message", receive);
      port.start();
      return () => port.off("message", receive);
    },
  };
}
