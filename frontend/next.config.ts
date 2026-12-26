import type { NextConfig } from "next";

// The Flask backend (backend/app.py) serves the API. The browser only talks to Next.js: /api/* is forwarded to
// Flask, so the login cookie stays on one origin.
const API_URL = process.env.API_URL || "http://127.0.0.1:5100";

// The handwriting tool (tools/handwriting) is a program of its own; it asks Flask who is signed in.
const HANDWRITING_URL = process.env.HANDWRITING_URL || "http://127.0.0.1:5200";

const nextConfig: NextConfig = {
  // the Docker image sets NEXT_OUTPUT=standalone (a small self-contained server); `npm start` uses the normal build
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  poweredByHeader: false,
  distDir: process.env.NEXT_DIST || ".next",   // the tests can build next to a running Kraing
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "Strict-Transport-Security", value: "max-age=31536000" },   // browsers ignore it on http://localhost
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },                         // no other website may show Kraing inside itself
      { key: "Referrer-Policy", value: "same-origin" },
      { key: "X-Robots-Tag", value: "noindex, nofollow" },                // a tool for a team: not for search engines
    ] }];
  },
  // Cloudflare also answers at http://: no password may travel that way
  async redirects() {
    return [{ source: "/:path*", destination: "https://:host/:path*", permanent: false, has: [
      { type: "header", key: "cf-visitor", value: '.*"scheme":"http".*' }, { type: "host", value: "(?<host>.+)" }] }];
  },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${API_URL}/api/:path*` },
      // a person's own Claude Code or ChatGPT (backend/api/auth/connect.py, tools/handwriting/hw_annotator/mcp.py)
      ...["oauth-protected-resource", "oauth-protected-resource/mcp", "oauth-authorization-server"].map(p =>
        ({ source: `/.well-known/${p}`, destination: `${API_URL}/.well-known/${p}` })),
      { source: "/oauth/:path*", destination: `${API_URL}/oauth/:path*` },
      { source: "/mcp", destination: `${HANDWRITING_URL}/mcp` },
      { source: "/handwriting", destination: `${HANDWRITING_URL}/` },
      { source: "/handwriting/:path*", destination: `${HANDWRITING_URL}/:path*` },
    ];
  },
  // audio uploads (up to 1 GB) and speech recognition go through the proxy
  experimental: { proxyClientMaxBodySize: "1gb", proxyTimeout: 10 * 60 * 1000 },
  // `npm run dev` opened as http://127.0.0.1:3000 (not only localhost); more hosts: DEV_ORIGINS=host1,host2
  allowedDevOrigins: ["127.0.0.1", ...(process.env.DEV_ORIGINS || "").split(",").filter(Boolean)],
  agentRules: false,   // do not write AGENTS.md into the project
};

export default nextConfig;
