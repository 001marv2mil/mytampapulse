"use client";

import { motion } from "framer-motion";

const PICKS = [
  { icon: "🥪", category: "EVENT", title: "Festivals and markets", detail: "What's on around the bay, with the place, time and price" },
  { icon: "🎨", category: "EVENT", title: "Arts and culture", detail: "Art shows, theater and pop-ups worth leaving the house for" },
  { icon: "💎", category: "HIDDEN GEM", title: "A hidden gem", detail: "The spots locals know and tourists don't" },
  { icon: "🎵", category: "NIGHTLIFE", title: "Live music and nightlife", detail: "Who's playing, where to go, and whether it's worth it" },
  { icon: "🌅", category: "DATE NIGHT", title: "Date night plans", detail: "Ready-made ideas, no research required" },
];

export default function SampleIssue() {
  return (
    <section className="py-20 px-6 bg-[#FFFBF7]">
      <div className="max-w-5xl mx-auto">
        <div className="grid lg:grid-cols-2 gap-12 items-start">

          {/* Left copy */}
          <motion.div initial={{ opacity: 0, y: 20 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}
            className="lg:sticky lg:top-28">
            <p className="text-pulse-orange text-xs font-bold tracking-[0.3em] uppercase mb-3">Inside Every Issue</p>
            <h2 className="font-heading text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-5 leading-tight">
              Here&apos;s what each issue covers.
            </h2>
            <p className="text-gray-500 text-base leading-relaxed mb-8">
              Not a blog. Not a press release. Just the best picks in Tampa, written like a friend who actually lives here.
            </p>

            <div className="space-y-3 mb-8">
              {["Zero filler. Every pick earns its spot.", "Written in plain English, not marketing copy.", "Covers all of Tampa Bay Ybor, SoHo, St. Pete, Seminole Heights.", "Built so you can actually use it for your weekend."].map((point) => (
                <div key={point} className="flex items-start gap-3">
                  <span className="text-green-500 mt-0.5 shrink-0">✓</span>
                  <p className="text-gray-600 text-sm">{point}</p>
                </div>
              ))}
            </div>

            <span className="inline-flex items-center gap-2 text-pulse-orange font-bold text-sm border border-orange-200 bg-white px-5 py-3 rounded-full">
              New issues coming soon
            </span>
          </motion.div>

          {/* Right picks preview */}
          <div className="space-y-3">
            {PICKS.map((pick, i) => (
              <motion.div key={i}
                initial={{ opacity: 0, x: 20 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }}
                transition={{ duration: 0.4, delay: i * 0.07 }}
                className="bg-white rounded-2xl border border-gray-100 hover:border-orange-200 p-5 flex items-start gap-4 transition-all duration-200 hover:shadow-md hover:shadow-orange-50">
                <span className="text-2xl shrink-0">{pick.icon}</span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className={`text-[10px] font-black tracking-wider px-2 py-0.5 rounded-full ${
                      pick.category === "HIDDEN GEM" ? "bg-amber-50 text-amber-600" :
                      pick.category === "DATE NIGHT" ? "bg-rose-50 text-rose-500" :
                      pick.category === "NIGHTLIFE" ? "bg-purple-50 text-purple-500" :
                      "bg-orange-50 text-pulse-orange"
                    }`}>{pick.category}</span>
                  </div>
                  <p className="text-gray-900 font-bold text-sm mb-0.5">{pick.title}</p>
                  <p className="text-gray-400 text-xs leading-relaxed">{pick.detail}</p>
                </div>
              </motion.div>
            ))}

            {/* Blur teaser */}
            <div className="relative">
              <div className="bg-white rounded-2xl border border-gray-100 p-5 flex items-start gap-4">
                <span className="text-2xl">🍹</span>
                <div>
                  <span className="text-[10px] font-black bg-teal-50 text-teal-600 px-2 py-0.5 rounded-full">HAPPY HOUR</span>
                  <p className="text-gray-900 font-bold text-sm mt-1">Happy hour finds</p>
                  <p className="text-gray-400 text-xs">Where to go after work · For subscribers</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
