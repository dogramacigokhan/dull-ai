import { toast } from "sonner";

/**
 * Copies `text`. Where the browser can't (plain http, e.g. a phone on the LAN, has no clipboard API), it selects the
 * text shown in `el` instead and says so, e.g. "Couldn't copy here. The command is selected."
 */
export async function copyOrSelect(text: string, el: HTMLElement | null, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Copied");
  } catch {
    if (el) window.getSelection()?.selectAllChildren(el);
    toast(`Couldn't copy here. The ${what} is selected.`);
  }
}
