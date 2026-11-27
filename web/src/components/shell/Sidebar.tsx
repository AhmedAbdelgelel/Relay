"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/cn";
import { useAppStore } from "@/lib/store";
import {
  IconCache,
  IconChat,
  IconClose,
  IconOverview,
  IconPlay,
  IconPlus,
  IconProviders,
  IconRequests,
  IconSettings,
  IconSpark,
  IconTrash,
} from "@/components/ui/icons";
import { ConnectionMenu } from "./ConnectionMenu";
import { useMobileNav } from "./MobileNav";

const NAV_GROUPS = [
  {
    title: "Inspect",
    items: [
      { href: "/", label: "Overview", Icon: IconOverview },
      { href: "/requests", label: "Requests", Icon: IconRequests },
    ],
  },
  {
    title: "Interact",
    items: [
      { href: "/playground", label: "Playground", Icon: IconPlay },
      { href: "/agent", label: "Agent", Icon: IconSpark },
    ],
  },
  {
    title: "Configure",
    items: [
      { href: "/cache", label: "Cache", Icon: IconCache },
      { href: "/providers", label: "Providers", Icon: IconProviders },
      { href: "/settings", label: "Settings", Icon: IconSettings },
    ],
  },
] as const;

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/" || pathname === "/overview";
  return pathname === href;
}

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { chats, activeChatId, newChat, selectChat, deleteChat } = useAppStore();
  const { open, close } = useMobileNav();

  /** Legacy #newChatBtn: start a chat and land on the playground to use it. */
  const startNewChat = () => {
    close();
    newChat();
    if (pathname !== "/playground") router.push("/playground");
  };

  return (
    <>
      {open ? (
        <div
          aria-hidden="true"
          onClick={close}
          className="fixed inset-0 z-40 bg-scrim backdrop-blur-[1px] md:hidden"
        />
      ) : null}
      <aside
        id="app-sidebar"
        aria-label="Sidebar"
        className={cn(
          "sticky top-0 flex h-dvh w-60 shrink-0 flex-col border-r border-line bg-canvas",
          // ≤767px: fixed slide-over drawer, hidden from tab order while closed.
          "max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:w-[272px] max-md:bg-surface max-md:shadow-pop max-md:transition-[translate,visibility] max-md:duration-200 max-md:ease-out",
          open ? "max-md:translate-x-0" : "max-md:invisible max-md:-translate-x-full",
        )}
      >
        <div className="flex h-12 shrink-0 items-center gap-2 px-3">
          <Link
            href="/"
            onClick={close}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-control px-1 py-1"
          >
            <span
              aria-hidden="true"
              className="bg-brand grid size-6 shrink-0 place-items-center rounded-[7px] text-[12px] font-bold text-white shadow-card"
            >
              R
            </span>
            <span className="text-[14px] font-semibold tracking-tight text-ink">Relay</span>
            <span className="rounded-pill border border-line px-1.5 py-px text-[10px] leading-4 text-ink-3">
              v0.1
            </span>
          </Link>
          <button
            type="button"
            onClick={close}
            aria-label="Close navigation"
            className="grid size-8 shrink-0 place-items-center rounded-control text-ink-2 transition-colors duration-150 hover:bg-wash hover:text-ink md:hidden"
          >
            <IconClose size={16} />
          </button>
        </div>

        <nav aria-label="Primary" className="mt-1 shrink-0 space-y-3 px-2">
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="space-y-0.5">
              <p className="px-2.5 pb-0.5 text-[10.5px] font-medium tracking-wider text-ink-3 uppercase">
                {group.title}
              </p>
              {group.items.map(({ href, label, Icon }) => {
                const active = isActive(pathname, href);
                return (
                  <Link
                    key={href}
                    href={href}
                    onClick={close}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group relative flex h-8 items-center gap-2.5 rounded-control px-2.5 text-[13px] transition-colors duration-150",
                      active
                        ? "bg-active font-medium text-ink"
                        : "text-ink-2 hover:bg-wash hover:text-ink",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-pill bg-accent transition-opacity duration-150",
                        active ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <Icon
                      size={16}
                      className={cn(
                        "shrink-0 transition-colors duration-150",
                        active ? "text-accent" : "text-ink-3 group-hover:text-ink-2",
                      )}
                    />
                    {label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="mt-5 flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-1.5">
            <span className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-ink-3 uppercase">
              <IconChat size={12} />
              Chats
              {chats.length > 0 ? (
                <span className="rounded-pill bg-neutral-soft px-1.5 text-[10px] leading-4 font-normal text-ink-3 tabular-nums">
                  {chats.length}
                </span>
              ) : null}
            </span>
            <button
              type="button"
              onClick={startNewChat}
              aria-label="New chat"
              title="New chat"
              className="grid size-6 place-items-center rounded-[6px] text-ink-3 transition-colors duration-150 hover:bg-wash hover:text-ink"
            >
              <IconPlus size={14} />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {chats.length === 0 ? (
              <p className="px-2.5 py-1.5 text-[12px] leading-5 text-ink-3">No chats yet</p>
            ) : (
              <ul className="space-y-0.5">
                {chats.map((chat) => {
                  const active = chat.id === activeChatId;
                  return (
                    <li key={chat.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => {
                          selectChat(chat.id);
                          close();
                        }}
                        aria-current={active ? "true" : undefined}
                        className={cn(
                          "flex h-8 w-full items-center rounded-control pr-8 pl-2.5 text-left text-[12.5px] transition-colors duration-150",
                          active
                            ? "bg-active font-medium text-ink"
                            : "text-ink-2 hover:bg-wash hover:text-ink",
                        )}
                      >
                        <span className="truncate">{chat.title}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteChat(chat.id)}
                        aria-label={`Delete chat ${chat.title}`}
                        className="absolute top-1/2 right-1 grid size-6 -translate-y-1/2 place-items-center rounded-[6px] text-ink-3 opacity-100 transition-[opacity,background-color,color] duration-150 hover:bg-wash hover:text-err focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                      >
                        <IconTrash size={12} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <div className="shrink-0 border-t border-line-subtle">
          <ConnectionMenu />
        </div>
      </aside>
    </>
  );
}
