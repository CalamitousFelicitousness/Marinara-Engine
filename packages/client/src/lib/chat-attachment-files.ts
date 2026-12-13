import { inferAttachmentType } from "../components/chat/composer/composer-attachments";
import { prepareImageAttachment } from "./chat-attachment-images";
import { readBlobAsDataUrl } from "./read-file";

export const CHAT_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
export const CHAT_ATTACHMENT_ACCEPT =
  "image/*,application/pdf,.pdf,.txt,.md,.markdown,.json,.jsonl,.csv,.log,.xml,.yaml,.yml";

/** Images go through the composer's resize/compress path; other files are read as-is. */
export async function prepareChatAttachment(file: File): Promise<{ type: string; data: string; name: string }> {
  const name = file.name || "pasted-file";
  if (file.type.startsWith("image/")) {
    const prepared = await prepareImageAttachment(file, name);
    return { type: prepared.type, data: prepared.data, name: prepared.name };
  }
  return { type: inferAttachmentType(file), data: await readBlobAsDataUrl(file), name };
}
