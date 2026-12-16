/** @type {import('next').NextConfig} */
module.exports = {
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