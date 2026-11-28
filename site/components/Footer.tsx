import Link from "next/link";
import PulseLogo from "@/components/PulseLogo";

// Site footer, matching the homepage design.
export default function Footer() {
  const link = "text-[#3A3531] transition-colors hover:text-pulse-orange";
  return (
    <footer className="border-t border-[#ECE6E1] bg-white">
      <div className="mx-auto flex max-w-[1180px] flex-col items-start gap-5 px-5 py-9 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <a href="/" aria-label="Tampa Pulse home">
          <PulseLogo small />
        </a>
        <div className="flex flex-wrap gap-5">
          <Link href="/newsletter" className={link}>This Week</Link>
          <Link href="/newsletter/access" className={link}>Subscriber access</Link>
          <Link href="/pulse-plus" className={link}>Pulse+</Link>
          <Link href="/advertise" className={link}>Advertise</Link>
          <a href="https://instagram.com/thetampapulse" target="_blank" rel="noopener noreferrer" className={link}>@thetampapulse</a>
        </div>
        <p className="text-[#6E6660]">&copy; {new Date().getFullYear()} Tampa Pulse &middot; Tampa Bay, FL</p>
      </div>
    </footer>
  );
}
