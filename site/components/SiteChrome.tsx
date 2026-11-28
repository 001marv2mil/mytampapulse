"use client";

import { usePathname } from "next/navigation";
import FloatingNav from "@/components/FloatingNav";
import FooterWrapper from "@/components/FooterWrapper";

// Routes that render standalone — no global nav or footer (e.g. event/checkout pages).
const STANDALONE_PREFIXES = ["/all-white-party"];

export default function SiteChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "";
  const standalone = STANDALONE_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );

  return (
    <>
      {!standalone && <FloatingNav />}
      {/* "site" scopes the headline, label and button styles in globals.css (event pages keep their own). */}
      {/* /email-preview shows the emails as they are sent, so it is left unstyled too. */}
      <main className={standalone || pathname === "/email-preview" ? undefined : "site"}>{children}</main>
      {!standalone && <FooterWrapper />}
    </>
  );
}
