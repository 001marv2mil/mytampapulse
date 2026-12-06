import Link from "next/link";
import { buildArchiveIssues } from "@/lib/newsletter-parser";
import { getPublishedIssues } from "@/lib/newsletter-store";

export const metadata = {
  title: "Archive | Tampa Pulse",
  description: "The Tampa Pulse archive. Weekly picks for events, nightlife, and hidden gems in Tampa. New issues coming soon.",
};

// An issue appears the moment its approved send starts, with no new deploy.
export const dynamic = "force-dynamic";

export default async function ArchivePage() {
  const archiveIssues = buildArchiveIssues(await getPublishedIssues());
  return (
    <div className="bg-[#0B0A09] pt-12 pb-20">
      {/* Header */}
      <div className="max-w-7xl mx-auto px-6 mb-16">
        <span className="text-pulse-orange text-xs font-semibold tracking-[0.3em] uppercase mb-4 block">
          Past Issues
        </span>
        <h1 className="font-heading text-4xl sm:text-5xl md:text-6xl font-bold text-white mb-4">
          Archive
        </h1>
        <p className="text-white/40 text-lg max-w-xl">
          {archiveIssues.length === 0
            ? <>A fresh start. The next issue lands here soon.</>
            : <>Missed a week? We&apos;ve got you. Browse every issue of Tampa Pulse.</>}
        </p>
      </div>

      {/* Grid */}
      <div className="max-w-7xl mx-auto px-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {archiveIssues.map((issue) => (
            <Link
              key={issue.id}
              href={`/newsletter/${issue.number}`}
              className="group relative rounded-2xl overflow-hidden h-[320px] cursor-pointer transition-all duration-500 hover:scale-[1.02] hover:shadow-2xl"
            >
              <div
                className="absolute inset-0 bg-cover bg-center transition-transform duration-700 group-hover:scale-110"
                style={{ backgroundImage: `url(${issue.image})` }}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-black/20" />
              <div className="absolute top-4 left-4 z-10">
                <span className="glass text-white/80 text-[10px] font-semibold tracking-wider uppercase px-3 py-1.5 rounded-full">
                  Issue #{issue.number}
                </span>
              </div>
              <div className="absolute top-4 right-4 z-10">
                <span className="text-pulse-orange text-xs font-medium">
                  {issue.eventCount} picks
                </span>
              </div>
              <div className="absolute bottom-0 left-0 right-0 p-5 z-10">
                <span className="text-white/30 text-xs font-medium block mb-2">
                  {issue.date}
                </span>
                <h3 className="font-heading text-xl font-bold text-white leading-tight">
                  {issue.title}
                </h3>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
