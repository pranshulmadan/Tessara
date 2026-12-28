import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Keep `next dev` from adding its own files to the project and from asking about upgrades.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
