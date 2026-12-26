import type { ChatDelta, WireMessage } from "./api.gen";

export class ChatDeltas {
  private recent = new Map<string, { revision: number; message: WireMessage }>();
  private latest = 0;

  reset() {
    this.recent.clear();
    this.latest = 0;
  }

  forget(sessionId: string) {
    this.recent.delete(sessionId);
  }

  apply({ sessionId, revision, base, keep, append, message }: ChatDelta): WireMessage | "duplicate" | "gap" {
    if (revision <= this.latest) return this.recent.get(sessionId)?.revision === revision ? "duplicate" : "gap";
    if (base != null) {
      const previous = this.recent.get(sessionId);
      if (!previous || previous.revision !== base || previous.message.id !== message.id ||
          !Number.isSafeInteger(keep) || keep < 1 || keep > previous.message.parts.length) return "gap";
      const parts = previous.message.parts.slice(0, keep);
      if (append != null) {
        const part = parts[keep - 1];
        if (typeof part.text !== "string") return "gap";
        parts[keep - 1] = { ...part, text: part.text + append };
      }
      message = { ...message, parts: parts.concat(message.parts) };
    } else if (keep !== 0 || append != null) {
      return "gap";
    }
    this.latest = revision;
    this.recent.delete(sessionId);
    this.recent.set(sessionId, { revision, message });
    if (this.recent.size > 16) this.recent.delete(this.recent.keys().next().value!);
    return message;
  }
}
