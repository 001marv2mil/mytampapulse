"use client";

import { useState } from "react";
import Link from "next/link";
import PulseLogo from "@/components/PulseLogo";

// Site header, matching the homepage design (public/home/index.html).
// Links to "/" use a plain <a> because the homepage is a static file and needs a full page load.
const links = [
  { label: "This Week", href: "/newsletter" },
  { label: "Pulse+", href: "/pulse-plus" },
  { label: "Partner with us", href: "/#partners" },
  { label: "Instagram", href: "https://instagram.com/thetampapulse" },
];

function NavLink({ href, label, className, onClick }: { href: string; label: string; className: string; onClick?: () => void }) {
  return href.startsWith("/") && !href.startsWith("/#") ? (
    <Link href={href} className={className} onClick={onClick}>{label}</Link>
  ) : (
    <a href={href} className={className} onClick={onClick}>{label}</a>
  );
}

export default function FloatingNav() {
  const [open, setOpen] = useState(false);

  return (
    <header className="sticky top-0 z-50 border-b border-[#ECE6E1] bg-white/[0.92] backdrop-blur-md">
      <div className="mx-auto flex h-[70px] max-w-[1180px] items-center justify-between gap-2 px-4 sm:gap-4 sm:px-5">
        <a href="/" aria-label="Tampa Pulse home" className="shrink-0">
          <PulseLogo />
        </a>

        <nav aria-label="Main" className="hidden items-center gap-[26px] text-base font-semibold min-[860px]:flex">
          {links.map((l) => (
            <NavLink key={l.label} href={l.href} label={l.label} className="text-[#3A3531] transition-colors hover:text-pulse-orange" />
          ))}
        </nav>

        <div className="flex items-center gap-1 sm:gap-2">
          <a
            href="/#join"
            className="inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-[14px] bg-pulse-orange px-3 text-sm font-bold text-white transition-colors hover:bg-pulse-orange-hover sm:px-[18px] sm:text-base"
          >
            Get it free
          </a>
          <button
            type="button"
            className="flex h-11 w-9 items-center justify-center text-[#3A3531] min-[860px]:hidden"
            onClick={() => setOpen(!open)}
            aria-label="Toggle menu"
            aria-expanded={open}
          >
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              {open ? <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    : <path strokeLinecap="round" strokeLinejoin="round" d="M4 7h16M4 12h16M4 17h16" />}
            </svg>
          </button>
        </div>
      </div>

      {open && (
        <nav aria-label="Menu" className="absolute inset-x-0 top-full border-b border-[#ECE6E1] bg-white px-5 py-3 shadow-lg min-[860px]:hidden">
          {[...links, { label: "Advertise", href: "/advertise" }].map((l) => (
            <NavLink key={l.label} href={l.href} label={l.label} onClick={() => setOpen(false)}
              className="block py-2.5 text-base font-semibold text-[#3A3531] hover:text-pulse-orange" />
          ))}
        </nav>
      )}
    </header>
  );
}
