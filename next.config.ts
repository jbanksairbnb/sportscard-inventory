import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Fonts read from disk by the lot "recent values" image route.
  outputFileTracingIncludes: {
    '/seller/[handle]/auctions/values/[lotId]': ['./assets/fonts/**'],
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
};

export default nextConfig;