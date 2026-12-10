/** @type {import('next').NextConfig} */
const apiBase = process.env.API_INTERNAL_URL ?? "http://localhost:8000";

// One id per build. The browser compares it with /build-id.txt to notice that the server was updated.
// The config is evaluated again in build worker processes; they inherit the variable, so all agree on one id.
process.env.GIZER_BUILD_ID ??= String(Date.now());
const buildId = process.env.GIZER_BUILD_ID;

const nextConfig = {
  generateBuildId: async () => buildId,
  env: { NEXT_PUBLIC_BUILD_ID: buildId },
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    // Every page carries its own security headers, whichever proxy is in front (audit 2026-12-09, S3). The API sets
    // its own, stricter ones. Scripts and styles: this site only; inline is allowed because the framework writes
    // inline bootstrap scripts and style attributes. Images: this site, attachments the owner picked (data:, blob:)
    // and ESPN's image host for team logos and player photos. Nothing may frame the site.
    const csp = [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'"}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://a.espncdn.com https://*.espncdn.com",
      "font-src 'self' data:",
      "connect-src 'self'",
      "worker-src 'self'",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; ");
    const security = [
      { key: "Content-Security-Policy", value: csp },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
    ];
    // The service worker and the offline page must be revalidated on every visit so a fix reaches phones at once.
    return [
      { source: "/((?!api/).*)", headers: security },
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
      { source: "/offline.html", headers: [{ key: "Cache-Control", value: "no-cache" }] },
    ];
  },
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${apiBase}/api/v1/:path*` }];
  },
  async redirects() {
    return [
      { source: "/today", destination: "/", permanent: false },
      { source: "/research", destination: "/research/daily", permanent: false },
      { source: "/props", destination: "/player-props", permanent: false },
    ];
  },
};

export default nextConfig;
