import { useContext, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { useQueries } from "@tanstack/react-query";
import { Menu } from "@base-ui/react/menu";
import { ChevronRight, Users } from "lucide-react";

import type { ChatMessage, ChatPart, ChatSession } from "../api";
import { agentStatuses, agentThreadIds, ownTranscript } from "../chatRendering";
import { delegateModelLabel, delegateStatus, mainChatId, type DelegateStatus } from "../delegates";
import { autoDir, fmtNumber } from "../i18n";
import { m } from "../paraglide/messages.js";
import { useWorkspace } from "../workspace";
import { WorkspaceDomContext } from "../WorkspaceDom";
import { spawnRowTitle } from "./chat/SubagentTranscript";
import { isSpawnPart } from "./chat/ToolRows";
import { delegateStatusColor, delegateStatusLabel } from "./DelegateCard";
import { HarnessLogo } from "./HarnessLogo";
import { useModelName } from "./pickerAgents";
import { MENU_POPUP, MenuItem, Spinner, Tooltip } from "./ui";
import { cn } from "./ui/cn";

const STATUS_ORDER: Record<DelegateStatus, number> = { asking: 0, approval: 0, running: 1, failed: 2, stopped: 2, finished: 3 };

type NativeSubagent = { messageId: string; partId: string; label: string; state: string | undefined; startedAt: number; transcript: ReturnType<typeof ownTranscript> };

function nativeSubagents(messages: ChatMessage[]): NativeSubagent[] {
  const threads = new Set<string>();
  const found: NativeSubagent[] = [];
  const visit = (part: ChatPart, message: ChatMessage) => {
    if (isSpawnPart(part)) {
      const tool = part.state?.input?.tool;
      const ids = agentThreadIds(part);
      const known = ids.length ? ids.every((id) => threads.has(id)) : typeof tool === "string" && tool !== "spawnAgent";
      for (const id of ids) threads.add(id);
      if (!known) {
        found.push({ messageId: message.id, partId: part.id, label: spawnRowTitle(part), state: part.state?.status, startedAt: message.createdAt, transcript: ownTranscript(part) });
      }
    }
    for (const child of part.children ?? []) visit(child, message);
  };
  for (const message of messages) for (const part of message.parts) visit(part, message);
  if (found.length) {
    const status = agentStatuses(messages, found.map((row) => row.partId));
    for (const row of found) row.state = status(row.partId);
  }
  return found;
}

const selectNativeSubagents = (data: { messages: ChatMessage[] }) => nativeSubagents(data.messages);

const PAGE_SIZE = 24;

export function SubagentMenu({ sessionId, sessions, onOpenChat, onOpenSubagent }: {
  sessionId: string;
  sessions: ChatSession[];
  onOpenChat: (sessionId: string) => void;
  onOpenSubagent: (sessionId: string, spawnPartId: string, label: string) => void;
}) {
  const { portalContainer } = useContext(WorkspaceDomContext);
  const { getFullChatMessagesQuery, getSubagentTranscriptQuery } = useWorkspace().queries;
  const modelName = useModelName();
  const trigger = useRef<HTMLButtonElement>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);

  const chats = sessions.filter((session) => mainChatId(sessions, session.id) === sessionId);
  const transcripts = useQueries({
    queries: chats.map((chat) => ({ ...getFullChatMessagesQuery(chat.id), refetchOnMount: true, select: selectNativeSubagents })),
  });
  const native = chats.flatMap((chat, index) => (transcripts[index]?.data ?? []).map((agent) => ({ chat, agent })));
  const snapshots = useQueries({
    queries: native.map(({ chat, agent }) => ({
      ...getSubagentTranscriptQuery(chat.id, agent.partId, agent.transcript, agent.messageId),
      enabled: agent.state !== "error" && Boolean(agent.transcript.native || agent.transcript.opencode),
    })),
  });

  const rows = [
    ...chats.filter((chat) => chat.delegate).map((chat) => {
      const status: DelegateStatus | null = delegateStatus(chat, sessions);
      return {
        key: chat.id, chat, status, unknown: false, startedAt: chat.createdAt,
        title: chat.title?.trim() || delegateModelLabel(chat, modelName),
        select: () => onOpenChat(chat.id),
      };
    }),
    ...native.map(({ chat, agent }, index) => {
      const { data, isError, isLoading } = snapshots[index];
      const state = data?.state?.status ?? agent.state;
      const status: DelegateStatus | null = isLoading || isError ? null
        : state === "error" ? "failed"
          : state === "completed" ? "finished"
            : data || chat.busy ? "running" : "stopped";
      return {
        key: `${chat.id}:${agent.partId}`, chat, status, unknown: isError, startedAt: agent.startedAt, title: agent.label,
        select: () => onOpenSubagent(chat.id, agent.partId, agent.label),
      };
    }),
  ].sort((a, b) => (a.status ? STATUS_ORDER[a.status] : 1) - (b.status ? STATUS_ORDER[b.status] : 1) || b.startedAt - a.startedAt);
  const error = [...transcripts, ...snapshots].find((query) => query.error)?.error;
  if (rows.length === 0 && !error) return null;

  const expandForKeyboard = (event: KeyboardEvent) => {
    if (limit >= rows.length || event.nativeEvent.isComposing) return;
    if (event.currentTarget === trigger.current && trigger.current.getAttribute("aria-expanded") !== "true") return;
    const search = event.key.length === 1 && !event.metaKey && !event.altKey && !event.ctrlKey;
    if (search || ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      flushSync(() => setLimit(Infinity));
    }
  };
  const label = m.workspace_subagents();
  const item = <MenuItem className="data-highlighted:bg-surface data-popup-open:bg-surface" />;
  return (
    <Menu.SubmenuRoot
      onOpenChange={(open, details) => { if (open && details.event.type === "keydown") setLimit(Infinity); }}
      onOpenChangeComplete={(open) => { if (!open) setLimit(PAGE_SIZE); }}
    >
      <Menu.SubmenuTrigger ref={trigger} onKeyDownCapture={expandForKeyboard} nativeButton delay={0} label={label} render={item}>
        <span className="flex min-w-0 items-center gap-3"><Users size={16} className="shrink-0" aria-hidden="true" /><span className="truncate">{label}</span></span>
        <span className="flex shrink-0 items-center gap-1 text-xs tabular-nums text-subtext">
          {fmtNumber(rows.length)}
          <ChevronRight size={14} aria-hidden="true" className="rtl:rotate-180" />
        </span>
      </Menu.SubmenuTrigger>
      <Menu.Portal container={portalContainer}>
        <Menu.Positioner className="z-70" alignOffset={-6} collisionPadding={8} positionMethod="fixed">
          <Menu.Popup
            aria-label={label}
            className={cn(MENU_POPUP, "w-80 max-w-(--available-width) max-h-[min(384px,var(--available-height))] p-1.5")}
            finalFocus={(type) => type === "keyboard" ? trigger.current : false}
            onKeyDownCapture={expandForKeyboard}
            onScroll={({ currentTarget }) => {
              if (limit >= rows.length) return;
              const height = currentTarget.firstElementChild?.getBoundingClientRect().height;
              if (!height) return;
              const bottom = Math.ceil((currentTarget.scrollTop + currentTarget.clientHeight) / height);
              if (bottom + PAGE_SIZE / 2 > limit) setLimit(bottom + PAGE_SIZE);
            }}
          >
            {rows.slice(0, limit).map(({ key, chat, status, unknown, title, select }, index) => (
              <Tooltip key={key} interactive content={autoDir(title)} side="top" className="flex w-full cursor-default">
                <Menu.Item nativeButton label={title} render={item} onClick={select} aria-posinset={index + 1} aria-setsize={rows.length}>
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0"><HarnessLogo harness={chat.harness} size={14} /></span>
                    <span className="truncate">{title}</span>
                  </span>
                  <span className={cn("flex shrink-0 items-center gap-1.5 text-xs", status ? delegateStatusColor(status) : "text-subtext")}>
                    {(status === "running" || !status && !unknown) && <Spinner />}
                    {status ? delegateStatusLabel(status) : unknown && m.settings_page_unknown()}
                  </span>
                </Menu.Item>
              </Tooltip>
            ))}
            {limit < rows.length && <div aria-hidden="true" style={{ height: `${(rows.length - limit) * 2}rem` }} />}
            {error && <div role="alert" className="px-2 py-1.5 text-sm text-accent-red">{m.workspace_subagents_failed({ error: error.message })}</div>}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.SubmenuRoot>
  );
}
