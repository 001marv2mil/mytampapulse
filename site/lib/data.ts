export interface Event {
  id: string;
  title: string;
  category: string;
  date: string;
  time?: string;
  location?: string;
  description?: string;
  image: string;
  isPremium?: boolean;
}

export interface DigestItem {
  id: string;
  text: string;
}

export interface HiddenGem {
  id: string;
  name: string;
  tagline: string;
  description: string;
  image: string;
}

export interface LiveMusic {
  id: string;
  artist: string;
  venue: string;
  date: string;
  image: string;
}

export interface NewsletterIssue {
  id: string;
  number: number;
  date: string;
  title: string;
  image: string;
  eventCount: number;
}

export interface Category {
  name: string;
  icon: string;
  description: string;
  count: number;
}

export interface PollOption {
  id: string;
  text: string;
  votes: number;
}

export interface CommunityResponse {
  id: string;
  name: string;
  text: string;
  date: string;
}

export interface CommunityPost {
  id: string;
  type: "poll" | "question" | "announcement" | "community_event";
  title: string;
  content: string;
  date: string;
  author: string;
  pollOptions?: PollOption[];
  responses?: CommunityResponse[];
  interestedCount?: number;
  eventDate?: string;
  eventLocation?: string;
  image?: string;
  pinned?: boolean;
}

export interface Headline {
  id: string;
  category: string;
  text: string;
}

export const headlines: Headline[] = [];

export const communityPosts: CommunityPost[] = [
  {
    id: "cp1",
    type: "announcement",
    title: "We hit 1,000 subscribers",
    content: "Tampa. We did it. 1,000 of you are now signed up for the Pulse. When I started this thing it was just me sending emails to like 40 friends. Now it's a real thing. Thank you for reading, sharing, and actually going out and doing the stuff we write about. That's the whole point. Here's to the next 1,000.",
    date: "Mar 25, 2026",
    author: "Tampa Pulse Team",
    pinned: true,
  },
  {
    id: "cp2",
    type: "poll",
    title: "Best rooftop bar in Tampa?",
    content: "Settle this once and for all. Which rooftop bar in Tampa is actually worth going to? Not the one with the best Instagram. The one you'd actually take your friends to on a Saturday night.",
    date: "Mar 24, 2026",
    author: "Tampa Pulse Team",
    pollOptions: [
      { id: "p1", text: "Edge Rooftop at Epicurean", votes: 127 },
      { id: "p2", text: "Fly Bar", votes: 89 },
      { id: "p3", text: "M.Bird at Armature Works", votes: 203 },
      { id: "p4", text: "Sky Bar at Club Prana", votes: 54 },
    ],
  },
  {
    id: "cp3",
    type: "question",
    title: "What neighborhood deserves more coverage?",
    content: "I feel like we cover Ybor and SoHo a lot (because there's a lot happening there). But Tampa is way bigger than two neighborhoods. What area do you want to see more of in the Pulse?",
    date: "Mar 22, 2026",
    author: "Tampa Pulse Team",
    responses: [
      { id: "r1", name: "Jessica M.", text: "Seminole Heights. There's so much happening on Florida Ave that never gets talked about.", date: "Mar 22" },
      { id: "r2", name: "David R.", text: "West Tampa. Willa's put it on the map but there's way more over there.", date: "Mar 22" },
      { id: "r3", name: "Kayla T.", text: "Dunedin! I know it's technically not Tampa but the brewery scene there is insane.", date: "Mar 23" },
      { id: "r4", name: "Marcus L.", text: "Temple Terrace is sleeping on itself. Kunafa King alone deserves a whole feature.", date: "Mar 23" },
    ],
  },
  {
    id: "cp5",
    type: "poll",
    title: "Overrated or underrated: Ybor City?",
    content: "I keep hearing both sides. Some people say Ybor is the heart of Tampa nightlife. Others say it peaked 5 years ago. Where do you stand?",
    date: "Mar 18, 2026",
    author: "Tampa Pulse Team",
    pollOptions: [
      { id: "p5", text: "Underrated. Ybor is still the move.", votes: 312 },
      { id: "p6", text: "Overrated. It's not what it used to be.", votes: 145 },
      { id: "p7", text: "Depends on the night.", votes: 267 },
    ],
  },
  {
    id: "cp6",
    type: "announcement",
    title: "Pulse+ is coming",
    content: "We've been working on something. Pulse+ is a paid tier that gives you early access to the newsletter, VIP perks at partner venues across Tampa, exclusive invite-only events, and a members-only group chat. It's not ready yet but it's close. If you want to be first in line, join the waitlist on the Pulse+ page.",
    date: "Mar 15, 2026",
    author: "Tampa Pulse Team",
  },
  {
    id: "cp7",
    type: "question",
    title: "Best hidden gem you've found from the Pulse?",
    content: "I write about hidden gems every week but I want to hear from you. What spot did you discover because of Tampa Pulse that you now go back to regularly?",
    date: "Mar 12, 2026",
    author: "Tampa Pulse Team",
    responses: [
      { id: "r5", name: "Chris B.", text: "Madame Fortune in Ybor. Went once and now it's my go-to date spot. Nobody knows about it.", date: "Mar 12" },
      { id: "r6", name: "Alina V.", text: "The Thai Temple Sunday Market. Changed my Sundays forever.", date: "Mar 13" },
      { id: "r7", name: "Tony S.", text: "Deviant Libation. $5 Sunday shows. Unreal.", date: "Mar 13" },
    ],
  },
];

// Sample data
export const categories: Category[] = [
  { name: "Events", icon: "01", description: "Curated events worth leaving the house for", count: 16 },
  { name: "Nightlife", icon: "02", description: "Rooftop bars, speakeasies, and the best after-dark spots", count: 8 },
  { name: "Food Spots", icon: "03", description: "The restaurants, trucks, and hidden kitchens locals swear by", count: 12 },
  { name: "Hidden Gems", icon: "04", description: "Secret spots and lowkey-fire finds only insiders know", count: 6 },
];

export const weekAtAGlance: string[] = [];

export const digest: DigestItem[] = [];

export const events: Event[] = [];

export const liveMusic: LiveMusic[] = [];

export const hiddenGems: HiddenGem[] = [];

export const archiveIssues: NewsletterIssue[] = [];
