import { cn } from "../../lib/utils";
import type { ChatMessage } from "./types";

const TypingIndicator = () => (
  <div className="flex items-center gap-1">
    <span className="h-2 w-2 animate-pulse rounded-full bg-slate-400" />
    <span className="h-2 w-2 animate-pulse rounded-full bg-slate-400 [animation-delay:150ms]" />
    <span className="h-2 w-2 animate-pulse rounded-full bg-slate-400 [animation-delay:300ms]" />
  </div>
);

interface MessageBubbleProps {
  message: ChatMessage;
}

export default function MessageBubble({ message }: MessageBubbleProps) {
  const isUser = message.role === "user";

  return (
    <div
      className={cn("flex w-full", isUser ? "justify-end" : "justify-start")}
    >
      <div
        className={cn(
          "max-w-[75%] rounded-2xl px-4 py-3 text-sm leading-relaxed shadow-subtle",
          isUser
            ? "bg-primary text-white"
            : "bg-white text-slate-800 border border-border",
        )}
      >
        {message.streaming && !message.content ? (
          <TypingIndicator />
        ) : (
          <span className="whitespace-pre-wrap">{message.content}</span>
        )}
      </div>
    </div>
  );
}
