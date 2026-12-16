/**
 * Where controls sat before they moved out of the chat header: the folder, model and mode controls
 * on its second line ("start"), a group's rounds and pause on its right ("end"). Hidden retained
 * chats keep their headers mounted, so the first header with a size is the one on screen.
 */
export function chatHeaderOrigin(side: "start" | "end" = "start"): DOMRect | undefined {
  for (const header of document.querySelectorAll<HTMLElement>("[data-chat-header]")) {
    const box = header.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    return side === "start"
      ? new DOMRect(box.left, box.bottom - box.height / 3, box.width / 2, box.height / 3)
      : new DOMRect(box.left + box.width / 2, box.top, box.width / 2, box.height);
  }
  return undefined;
}
