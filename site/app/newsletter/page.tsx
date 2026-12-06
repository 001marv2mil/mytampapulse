import { buildArchiveIssues } from "@/lib/newsletter-parser";
import { getPublishedIssues } from "@/lib/newsletter-store";
import NewsletterGrid from "./NewsletterGrid";

export const metadata = {
  title: "Newsletter | Tampa Pulse",
  description: "The Tampa Pulse newsletter. Tampa's best weekly picks, events, and hidden gems. New issues coming soon.",
};

// An issue appears the moment its approved send starts, with no new deploy.
export const dynamic = "force-dynamic";

export default async function NewsletterDashboard() {
  const issues = buildArchiveIssues(await getPublishedIssues());
  return <NewsletterGrid issues={issues} />;
}
