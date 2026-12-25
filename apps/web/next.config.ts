import type { NextConfig } from "next";

const STATIC_SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
];

const config: NextConfig = {
  poweredByHeader: false,
  // The new job form posts its attached files to a server action: `ATTACHMENT_LIMITS.totalBytes` plus the form's own fields.
  experimental: { mcpServer: false, serverActions: { bodySizeLimit: "9mb" } },
  transpilePackages: ["@factory/core", "@factory/db", "@factory/driver", "@factory/events", "@factory/github", "@factory/sandbox", "@factory/sources"],
  headers: async () => [{ source: "/:path*", headers: STATIC_SECURITY_HEADERS }],
  redirects: async () => [
    { source: "/connect", destination: "/settings/harnesses", permanent: false },
    { source: "/members", destination: "/settings/members", permanent: false },
    { source: "/account", destination: "/settings/account", permanent: false },
  ],
};

export default config;
