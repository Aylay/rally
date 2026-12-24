import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@rally/engine"],
  // `next dev` writes no file in the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
