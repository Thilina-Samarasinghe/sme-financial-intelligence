import type { NextConfig } from 'next';

const standalone = process.env.NEXT_OUTPUT === 'standalone';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Standalone output is for Docker images (Linux). On Windows it needs symlink privileges.
  output: standalone ? 'standalone' : undefined,
  // Trace from the monorepo root (the build runs in apps/web), so the image layout is
  // apps/web/server.js + node_modules. No runtime imports here: importing node modules
  // in this file changes how Next loads it and breaks Tailwind's PostCSS plugin in dev.
  ...(standalone ? { outputFileTracingRoot: `${process.cwd()}/../..` } : {}),
  poweredByHeader: false,
};

export default nextConfig;
