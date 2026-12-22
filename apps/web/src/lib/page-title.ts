import type { Metadata } from "next";

export const APP_TITLE = "Software Factory";

const SEPARATOR = " · ";

/** The root layout's title: a page's own title comes first, so tabs and history tell pages apart. */
export const ROOT_TITLE = { template: `%s${SEPARATOR}${APP_TITLE}`, default: APP_TITLE } as const;

/** A page's metadata, most specific part first, such as `pageTitle(job.title, "Jobs")`. The root template adds the app. */
export const pageTitle = (...parts: string[]): Metadata => ({ title: parts.join(SEPARATOR) });

/** The whole tab title, for a client that sets document.title itself. */
export const documentTitle = (...parts: string[]): string => [...parts, APP_TITLE].join(SEPARATOR);

/** The Inbox's own title with its count, worded alike by the server's metadata and the live tab. */
export const inboxPageTitle = (count: number) => (count > 0 ? `Inbox (${count})` : "Inbox");
