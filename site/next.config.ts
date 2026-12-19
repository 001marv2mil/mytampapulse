import type { NextConfig } from "next";

const securityHeaders = [
  // Prevent clickjacking. Framing is limited by frame-ancestors below: our own pages (they iframe
  // /venue-map.html) and the founders' HQ app (its Website tab shows the live site). X-Frame-Options
  // cannot name a second site, so it is not sent and frame-ancestors does the job.
  // Stop MIME type sniffing
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Force HTTPS for 1 year
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  // Disable browser features not needed
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // Referrer policy — don't leak full URL in referrer headers
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Content Security Policy — allow Unsplash images, block inline scripts from unknown sources
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://unpkg.com https://www.youtube.com https://s.ytimg.com https://connect.facebook.net", // unpkg=Leaflet; youtube+ytimg=IFrame API; facebook=pixel
      "style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com",
      "img-src 'self' data: https://images.unsplash.com https://plus.unsplash.com https://server.arcgisonline.com https://randomuser.me https://www.facebook.com https://unpkg.com",
      "font-src 'self' https://fonts.gstatic.com",
      "connect-src 'self' https://*.supabase.co https://api.resend.com https://graph.facebook.com https://www.facebook.com https://connect.facebook.net",
      // 'self' for venue-map.html, YouTube for audio player, Google for the ticket-page map embed
      "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://www.google.com",
      "frame-ancestors 'self' https://tampa-pulse-hq.tampapulse.workers.dev",
    ].join("; "),
  },
];

// The full issue page (app/newsletter/[issue]/read/route.ts) shows the issue's pictures from any https
// address, which the site-wide policy above does not allow, and it runs exactly one script: the tiny
// reading-progress bar one, named here by its hash and nothing else loosened. This is the same text as
// READ_PAGE_CSP in lib/newsletter-read.ts (a test keeps the two equal, and checks this hash against the
// script that is really in the page). If you change that script, the test prints the new hash: paste it here.
const readPageCsp = [
  "default-src 'none'",
  "script-src 'sha256-ogaClTISOro9oqFlIs7vJ4rYB2VRINhywwc6/Spcyy4='",
  "style-src 'unsafe-inline'",
  "img-src https: data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      { protocol: "https", hostname: "plus.unsplash.com" },
    ],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      // Only for the full issue page. A header listed later replaces an earlier one of the same name
      // (the route's own copy would be dropped, because the earlier one is already on the response),
      // so just these two change there; every other security header above still applies.
      // Any segment matches, not only digits: a percent-encoded number such as /newsletter/%35%32/read
      // reaches the same route, and the route checks the number itself.
      {
        source: "/newsletter/:issue/read",
        headers: [
          { key: "Content-Security-Policy", value: readPageCsp },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // No-hyphen alias for the guest-list-lobby group chat link
      { source: "/guestlistlobby", destination: "/guestlist-lobby", permanent: false },
    ];
  },
  async rewrites() {
    return {
      // Static pages from Cyphr10's homepage design. They must run before app routes,
      // because app/page.tsx also answers "/". Delete the "/" line to bring the old homepage back.
      beforeFiles: [
        { source: "/", destination: "/home/index.html" },
        { source: "/shaqs-big-chicken-citrus-park", destination: "/shaqs-big-chicken-citrus-park/index.html" },
        { source: "/matilde-mexican-steakhouse-tampa-riverwalk", destination: "/matilde-mexican-steakhouse-tampa-riverwalk/index.html" },
      ],
      afterFiles: [
        // Ticket page is the static site cloned from cyphr10/all-white-rnb
        { source: "/all-white-party", destination: "/all-white-rnb/index.html" },
        // Photos in articles that were approved in HQ are served by HQ (public, cached for a year)
        { source: "/media/:path*", destination: "https://tampa-pulse-hq.tampapulse.workers.dev/media/:path*" },
      ],
      // Last resort, after every real page and file: a one-segment address may be an article that
      // was approved in HQ. The route answers 404 when it is not one.
      fallback: [
        { source: "/:slug([a-z0-9][a-z0-9-]{2,100})", destination: "/api/hq-article/:slug" },
      ],
    };
  },
};

export default nextConfig;
