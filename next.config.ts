import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // A self-contained server (server.js + the node_modules it needs) for the Docker image on Railway.
  output: 'standalone',
  // The app's own folder is the root, even when another lockfile sits in a folder above it.
  outputFileTracingRoot: process.cwd(),
  poweredByHeader: false,
  // Live score streams (Server-Sent Events) must never be buffered by a compressor; they send
  // `Cache-Control: no-transform`, which the compressor respects. Pages are still compressed.
  compress: true,
  // Packages that talk to the network or load native code stay outside the server bundle.
  serverExternalPackages: ['pg', 'pg-boss', '@aws-sdk/client-s3', '@aws-sdk/s3-request-presigner', 'stripe', 'web-push'],
  turbopack: {
    root: process.cwd(),
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  images: {
    // Logos, photos and news images are served by the app itself from the storage bucket (/media/...).
    localPatterns: [{ pathname: '/media/**' }, { pathname: '/brand/**' }],
    qualities: [75, 90],
  },
  experimental: {
    // forbidden() renders app/forbidden.tsx (403) when someone lacks a role
    authInterrupts: true,
    serverActions: {
      bodySizeLimit: '12mb',
    },
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      // the embeds are made to be framed by any website
      { source: '/embed/:path*', headers: [{ key: 'Content-Security-Policy', value: 'frame-ancestors *' }] },
    ];
  },
};

export default nextConfig;
