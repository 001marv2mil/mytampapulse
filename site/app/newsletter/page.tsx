import { getArchiveIssues } from "@/lib/newsletter-parser";
import NewsletterGrid from "./NewsletterGrid";

export const metadata = {
  title: "Newsletter | Tampa Pulse",
  description: "The Tampa Pulse newsletter. Tampa's best weekly picks, events, and hidden gems. New issues coming soon.",
};

export default function NewsletterDashboard() {
  const issues = getArchiveIssues();
  return <NewsletterGrid issues={issues} />;
}
