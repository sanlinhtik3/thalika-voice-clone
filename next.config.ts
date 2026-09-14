import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // src/proxy.ts makes Next buffer every request body so both the proxy and the route can read it,
    // and it silently TRUNCATES anything over the 10MB default. A generate request carries the
    // reference clip as base64 (a 10MB clip is ~13.4MB of JSON), which would arrive cut short and
    // fail to parse. Leave headroom above the largest legitimate body.
    proxyClientMaxBodySize: "32mb"
  }
};

export default nextConfig;
