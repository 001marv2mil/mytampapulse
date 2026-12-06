// The one referral reward ladder. Every email and page that names a reward reads
// it from here, so they cannot drift apart. Lowest value first.
//
// These are giveaway entries, never guaranteed prizes: word them as "entry" or
// "entered for". Do not add a value, deadline or other term to a prize here.

export type Reward = {
  count: number;
  prize: string;
  emoji: string;
  /** Said in the milestone email only. */
  announced?: string;
};

export const REWARDS: readonly Reward[] = [
  { count: 5, prize: "dinner for 2 at Bern's Steak House", emoji: "🍽️" },
  { count: 10, prize: "a $250 Tampa Bay gift card", emoji: "💳" },
  { count: 25, prize: "Ray-Ban Meta smart glasses", emoji: "🕶️", announced: "winner announced monthly" },
];

/** The reward reached by exactly this many referrals, if any. */
export const rewardAt = (count: number) => REWARDS.find((reward) => reward.count === count);

/** The first reward that takes more referrals than this. */
export const nextReward = (count: number) => REWARDS.find((reward) => reward.count > count);
