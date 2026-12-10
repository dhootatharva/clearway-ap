import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every page here shows live data, so the cache-first rendering mode that
  // the starter template switches on is turned off.
  cacheComponents: false,
  // Database drivers are loaded by Node at run time, not bundled.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  // The built-in sample invoices must ship with the server code.
  outputFileTracingIncludes: {
    "/api/**": ["./samples/**"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
