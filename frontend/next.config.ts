import type { NextConfig } from "next";
import { join } from "node:path";

// The pages are plain files (frontend/out). The Worker (worker/index.js) sends them and answers /api.
const nextConfig: NextConfig = {
  output: "export",
  poweredByHeader: false,
  turbopack: { root: join(import.meta.dirname, "..") },   // the pages use ../local, the part that works in the browser
  agentRules: false,   // do not write AGENTS.md into the project
};

export default nextConfig;
