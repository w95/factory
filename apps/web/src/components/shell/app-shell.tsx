"use client";

import type { Role } from "@factory/core";
import { ChevronsUpDownIcon, LogOutIcon, MoonIcon, PanelLeftIcon, SearchIcon, SunIcon, UserIcon, XIcon } from "lucide-react";
import { LayoutGroup, MotionConfig, motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { createContext, type ReactElement, type ReactNode, use, useEffect, useState, useTransition } from "react";
import { signOut } from "@/app/actions";
import { LogoTile } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { insideLayer, isTyping } from "@/components/kit/use-list-keys";
import { KEYS, pressedKey } from "@/components/palette/shortcuts";
import { Keys, usePalette } from "@/components/palette/palette";
import { PaletteProvider } from "@/components/palette/palette-provider";
import { Kbd } from "@/components/ui/kbd";
import { Menu, MenuItem, MenuLinkItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Sheet, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { UserAvatar } from "@/components/user-avatar";
import { cn } from "@/lib/utils";
import { useBoard } from "../../live/board-provider";
import { badgeOf } from "../../live/use-board-feed";
import { useNow } from "../../live/use-now";
import { activeHref, CONTENT_ID, type NavBadge, navFor, SIDEBAR_COOKIE } from "./nav";
import { NAV_MARK, navItemTone } from "./nav-item";
import { NavPending } from "./nav-pending";

export type SetupProgress = { done: number; total: number };

const spring = { type: "spring", stiffness: 500, damping: 40 } as const;

const Shell = createContext<{ openNav: () => void } | null>(null);

export function useShell() {
  const shell = use(Shell);
  if (!shell) throw new Error("useShell needs the dashboard layout's AppShell");
  return shell;
}

function RailTip({ collapsed, label, children }: { collapsed: boolean; label: ReactNode; children: ReactElement }) {
  return (
    <Tooltip disabled={!collapsed}>
      <TooltipTrigger render={children} />
      <TooltipPopup side="right" sideOffset={8}>
        {label}
      </TooltipPopup>
    </Tooltip>
  );
}

function useInboxCount() {
  const board = useBoard();
  return badgeOf(board, new Date(useNow() ?? board.readAt));
}

// Blue marks what needs the owner (the Inbox); setup progress is neutral.
const railDot = (tone: "primary" | "neutral") => <span aria-hidden className={cn("absolute top-1.5 left-6 size-1.5 rounded-full ring-2 ring-background", tone === "primary" ? "bg-primary" : "bg-muted-foreground")} />;

/** Expanded, the setup row below the nav shows the progress, so only the collapsed rail marks the Setup item. */
export function NavItemBadge({ source, collapsed }: { source: NavBadge; collapsed: boolean }) {
  const count = useInboxCount();
  if (source === "setup") return collapsed ? railDot("neutral") : null;
  if (count === 0) return null;
  return collapsed ? (
    railDot("primary")
  ) : (
    <span data-inbox-badge={count} className="text-xs font-medium text-primary-text tabular-nums">
      {count}
    </span>
  );
}

function AccountMenu({ login, collapsed }: { login: string; collapsed: boolean }) {
  const { resolvedTheme, setTheme } = useTheme();
  const [, startTransition] = useTransition();
  const dark = resolvedTheme === "dark";
  const fade = cn("transition-opacity duration-150", collapsed && "pointer-events-none opacity-0");
  return (
    <Menu>
      <MenuTrigger
        aria-label={`Account menu for ${login}`}
        className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 overflow-hidden rounded-md px-1.5 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent"
      >
        <UserAvatar login={login} size="sm" />
        <span className={cn("min-w-0 flex-1 truncate", fade)}>{login}</span>
        <ChevronsUpDownIcon className={cn("size-3.5 shrink-0 text-muted-foreground", fade)} />
      </MenuTrigger>
      <MenuPopup align="start" side="top" className="w-52">
        <MenuLinkItem render={<Link href="/settings/account" />}>
          <UserIcon />
          Account
        </MenuLinkItem>
        <MenuItem onClick={() => setTheme(dark ? "light" : "dark")}>
          {dark ? <SunIcon /> : <MoonIcon />}
          {dark ? "Light mode" : "Dark mode"}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => startTransition(() => signOut())}>
          <LogOutIcon />
          Sign out
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

const SETUP_HIDDEN_KEY = "factory:setup-hidden";

/** Hidden until the progress changes, so finishing or losing a step brings the row back. */
function useSetupHidden(progress: string): [boolean, () => void] {
  const [hiddenAt, setHiddenAt] = useState<string | null>(null);
  useEffect(() => {
    try {
      setHiddenAt(window.localStorage.getItem(SETUP_HIDDEN_KEY));
    } catch {}
  }, []);
  const hide = () => {
    setHiddenAt(progress);
    try {
      window.localStorage.setItem(SETUP_HIDDEN_KEY, progress);
    } catch {}
  };
  return [hiddenAt === progress, hide];
}

function SetupRow({ setup, onNavigate }: { setup: SetupProgress; onNavigate?: (() => void) | undefined }) {
  const [hidden, hide] = useSetupHidden(`${setup.done}/${setup.total}`);
  if (hidden) return null;
  const percent = Math.round((setup.done / setup.total) * 100);
  return (
    <div data-setup-card className="group/setup relative mx-1.5 mb-1.5 flex items-center rounded-md hover:bg-accent/60">
      <Link
        href="/setup"
        onClick={onNavigate}
        aria-label={`${setup.done} of ${setup.total} steps set up, open the checklist`}
        className="flex h-9 min-w-0 flex-1 flex-col justify-center gap-1.5 rounded-md ps-2.5 pe-8 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground group-hover/setup:text-foreground">Setup</span>
          <span className="text-muted-foreground tabular-nums">
            {setup.done}/{setup.total}
          </span>
        </span>
        <span aria-hidden className="h-0.5 overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full bg-muted-foreground" style={{ width: `${percent}%` }} />
        </span>
      </Link>
      <Button aria-label="Hide setup progress" onClick={hide} size="icon-xs" variant="ghost" className="absolute end-1 text-muted-foreground opacity-0 group-hover/setup:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100">
        <XIcon />
      </Button>
    </div>
  );
}

function ToggleTip({ collapsed }: { collapsed: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      {collapsed ? "Expand" : "Collapse"}
      <Kbd>[</Kbd>
    </span>
  );
}

function SearchButton({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: (() => void) | undefined }) {
  const { openPalette, platform } = usePalette();
  const fade = cn("transition-opacity duration-150", collapsed && "pointer-events-none opacity-0");
  return (
    <RailTip collapsed={collapsed} label="Search">
      <button
        type="button"
        aria-label="Search"
        aria-keyshortcuts={platform === "mac" ? "Meta+K" : "Control+K"}
        onClick={() => {
          onNavigate?.();
          openPalette();
        }}
        className="flex h-7 cursor-pointer items-center gap-2 overflow-hidden rounded-md border border-input bg-input/30 px-2.5 text-[13px] text-muted-foreground outline-none hover:bg-input/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <SearchIcon aria-hidden className="size-4 shrink-0" />
        <span className={cn("min-w-0 flex-1 truncate text-left", fade)}>Search</span>
        <Keys keys={["mod", "k"]} platform={platform} className={cn(fade, "max-md:hidden")} />
      </button>
    </RailTip>
  );
}

interface SidebarProps {
  role: Role;
  login: string;
  setup: SetupProgress | null;
  collapsed: boolean;
  onToggle?: () => void;
  onNavigate?: () => void;
}

function Sidebar({ role, login, setup, collapsed, onToggle, onNavigate }: SidebarProps) {
  const pathname = usePathname();
  const groups = navFor(role, setup === null);
  const active = activeHref(groups, pathname);
  const inboxCount = useInboxCount();
  const fade = cn("transition-opacity duration-150", collapsed && "pointer-events-none opacity-0");
  return (
    <div className="flex h-full min-h-0 flex-col text-sm whitespace-nowrap">
      {/* Centering in the 43px row below the border would put the tile at y 11.5 and blur its edges. */}
      <div className="flex h-11 shrink-0 items-start border-b px-1.5 pt-1.5">
        <Link href="/" onClick={onNavigate} className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <LogoTile />
          <span className={cn("min-w-0 truncate font-medium", fade)}>Software Factory</span>
        </Link>
      </div>
      <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-1.5 py-2 [scrollbar-width:thin]">
        <SearchButton collapsed={collapsed} onNavigate={onNavigate} />
        {groups.map((group) => (
          <div key={group.label} className="flex flex-col gap-px">
            <div className="relative flex h-6 items-center px-2.5">
              <span className={cn("text-xs text-muted-foreground", fade)}>{group.label}</span>
              {collapsed ? <span aria-hidden className="absolute inset-x-3 top-1/2 h-px bg-border" /> : null}
            </div>
            {group.items.map(({ href, label, icon: Icon, badge }) => {
              const on = active === href;
              const progress = badge === "setup" && setup ? `${setup.done} of ${setup.total} done` : null;
              const name = badge === "inbox" && inboxCount > 0 ? `${label}, ${inboxCount} need you` : progress ? `${label}, ${progress}` : label;
              const tip = badge === "inbox" && inboxCount > 0 ? `${label} · ${inboxCount}` : setup && badge === "setup" ? `${label} · ${setup.done}/${setup.total}` : label;
              return (
                <RailTip key={href} collapsed={collapsed} label={<span className="tabular-nums">{tip}</span>}>
                  <Link
                    href={href}
                    onClick={onNavigate}
                    aria-current={on ? "page" : undefined}
                    aria-label={name}
                    className={cn(
                      "relative flex h-7 items-center gap-2 overflow-hidden rounded-md px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      navItemTone(on),
                    )}
                  >
                    {on ? <motion.span layoutId="sidebar-active" transition={spring} className={NAV_MARK} /> : null}
                    <Icon aria-hidden className="size-4 shrink-0" />
                    <span className={cn("min-w-0 flex-1 truncate", fade)}>{label}</span>
                    {badge ? <NavItemBadge source={badge} collapsed={collapsed} /> : null}
                    <NavPending />
                  </Link>
                </RailTip>
              );
            })}
          </div>
        ))}
      </nav>
      {setup && !collapsed ? <SetupRow setup={setup} onNavigate={onNavigate} /> : null}
      {onToggle && collapsed ? (
        <div className="flex h-10 shrink-0 items-center justify-center border-t">
          <RailTip collapsed label={<ToggleTip collapsed />}>
            <Button aria-label="Expand sidebar" aria-expanded={false} onClick={onToggle} size="icon-sm" variant="ghost">
              <PanelLeftIcon />
            </Button>
          </RailTip>
        </div>
      ) : null}
      <div className="flex h-10 shrink-0 items-center gap-1 border-t px-1.5">
        <AccountMenu login={login} collapsed={collapsed} />
        {onToggle && !collapsed ? (
          <RailTip collapsed label={<ToggleTip collapsed={false} />}>
            <Button aria-label="Collapse sidebar" aria-expanded onClick={onToggle} size="icon-sm" variant="ghost">
              <PanelLeftIcon />
            </Button>
          </RailTip>
        ) : null}
      </div>
    </div>
  );
}

export function AppShell({ role, login, setup, defaultCollapsed, children }: { role: Role; login: string; setup: SetupProgress | null; defaultCollapsed: boolean; children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [navOpen, setNavOpen] = useState(false);

  useEffect(() => {
    document.cookie = `${SIDEBAR_COOKIE}=${collapsed ? "collapsed" : "expanded"}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
  }, [collapsed]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (pressedKey(KEYS.anywhere.sidebar, event) === null || isTyping(event.target) || insideLayer(event.target)) return;
      setCollapsed((c) => !c);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 48rem)");
    const closeOnDesktop = () => {
      if (desktop.matches) setNavOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  const sidebar = { role, login, setup };
  return (
    <MotionConfig reducedMotion="user">
      <PaletteProvider role={role} setupDone={setup === null} collapsed={collapsed} onToggleSidebar={() => setCollapsed((c) => !c)}>
        <Shell value={{ openNav: () => setNavOpen(true) }}>
          <a
            href={`#${CONTENT_ID}`}
            onClick={(event) => {
              // Focus the page without writing #content into the URL, history and copied links.
              const content = document.getElementById(CONTENT_ID);
              if (!content) return;
              event.preventDefault();
              content.focus({ preventScroll: true });
              window.scrollTo({ top: 0 });
            }}
            className="fixed top-2 left-2 z-50 -translate-y-16 rounded-md bg-background px-3 py-1.5 text-[13px] font-medium shadow-xs/5 ring-2 ring-ring transition-transform focus-visible:translate-y-0 motion-reduce:transition-none">
            Skip to content
          </a>
          <div className="flex min-h-dvh w-full bg-background">
            <LayoutGroup id="sidebar">
              <motion.aside
                aria-label="Sidebar"
                animate={{ width: collapsed ? 48 : 232 }}
                initial={false}
                transition={spring}
                data-collapsed={collapsed || undefined}
                className="sticky top-0 hidden h-dvh shrink-0 self-start overflow-hidden border-e md:block"
              >
                <Sidebar {...sidebar} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
              </motion.aside>
            </LayoutGroup>
            <Sheet open={navOpen} onOpenChange={setNavOpen}>
              <SheetPopup side="left" className="w-64 max-w-[85%] md:hidden">
                <SheetTitle className="sr-only">Navigation</SheetTitle>
                <LayoutGroup id="sidebar-sheet">
                  <div className="h-full">
                    <Sidebar {...sidebar} collapsed={false} onNavigate={() => setNavOpen(false)} />
                  </div>
                </LayoutGroup>
              </SheetPopup>
            </Sheet>
            <div className="flex min-w-0 flex-1 flex-col">{children}</div>
          </div>
        </Shell>
      </PaletteProvider>
    </MotionConfig>
  );
}
