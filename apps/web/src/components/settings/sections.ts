import { type Action, can, type Role } from "@factory/core";
import { BlocksIcon, KeyRoundIcon, type LucideIcon, PlugIcon, SlidersHorizontalIcon, UserIcon, UsersIcon } from "lucide-react";

export interface SettingsSectionLink {
  href: string;
  label: string;
  icon: LucideIcon;
  can?: Action;
  group: "Workspace" | "You";
  /** The page's h1 and the line under it. */
  description: string;
}

/** A section without `can` is open to every signed-in person, so a member always has Account. */
export const SETTINGS_SECTIONS: readonly SettingsSectionLink[] = [
  { href: "/settings", label: "General", icon: SlidersHorizontalIcon, can: "change_settings", group: "Workspace", description: "Defaults for new jobs, and how many run at once." },
  { href: "/settings/harnesses", label: "Harnesses", icon: KeyRoundIcon, can: "change_settings", group: "Workspace", description: "The harnesses a job can run on. Connect one with an API key or a subscription." },
  { href: "/settings/mcp", label: "MCP servers", icon: PlugIcon, can: "change_settings", group: "Workspace", description: "Tools every agent can call. Each call goes through the factory, so a server's credential never enters a sandbox." },
  { href: "/settings/members", label: "Members", icon: UsersIcon, can: "manage_members", group: "Workspace", description: "Who can get in. Members file, answer, steer, take over and merge; only the owner changes settings." },
  { href: "/settings/integrations", label: "Integrations", icon: BlocksIcon, can: "change_settings", group: "Workspace", description: "Where work comes from and where it goes." },
  { href: "/settings/account", label: "Account", icon: UserIcon, group: "You", description: "How you sign in, and the Slack or Linear accounts that act as you." },
];

export const settingsSectionsFor = (role: Role): SettingsSectionLink[] => SETTINGS_SECTIONS.filter((section) => section.can === undefined || can(role, section.can));

export const settingsSection = (href: string): SettingsSectionLink => {
  const section = SETTINGS_SECTIONS.find((candidate) => candidate.href === href);
  if (!section) throw new Error(`no settings section at ${href}`);
  return section;
};
