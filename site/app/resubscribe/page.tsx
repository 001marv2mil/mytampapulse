"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

// Where the "confirm you want to come back" email leads. Opening this page
// changes nothing, because mail scanners open links on their own: only pressing
// the button does.
function ResubscribeForm() {
  const searchParams = useSearchParams();
  const token = searchParams.get("t");
  const [status, setStatus] = useState<"confirm" | "loading" | "done" | "error">("confirm");

  const handleConfirm = async () => {
    if (!token) return;
    setStatus("loading");
    try {
      const res = await fetch("/api/resubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) throw new Error();
      setStatus("done");
    } catch {
      setStatus("error");
    }
  };

  if (!token) {
    return (
      <div className="text-center">
        <h1 className="font-heading text-3xl font-black text-gray-900 mb-4">Invalid link</h1>
        <p className="text-gray-500 text-sm">This link is missing or invalid.</p>
        <a href="/" className="inline-block mt-6 text-pulse-orange font-semibold text-sm hover:underline">
          Go home
        </a>
      </div>
    );
  }

  return (
    <div className="text-center">
      {status === "confirm" && (
        <>
          <div className="text-5xl mb-6">👋</div>
          <h1 className="font-heading text-3xl sm:text-4xl font-black text-gray-900 mb-4">
            Want to come back?
          </h1>
          <p className="text-gray-500 text-sm max-w-sm mx-auto mb-8">
            Press the button and the weekly Tampa Pulse newsletter will reach you again. Until you do, you stay unsubscribed.
          </p>
          <button
            type="button"
            onClick={handleConfirm}
            className="bg-gray-900 hover:bg-black text-white font-bold px-8 py-3.5 rounded-xl text-sm transition-all duration-200 hover:scale-[1.02]"
          >
            Yes, subscribe me again
          </button>
          <p className="mt-4">
            <a href="/" className="text-gray-400 text-xs hover:text-gray-600 transition-colors">
              No thanks
            </a>
          </p>
        </>
      )}

      {status === "loading" && (
        <p className="text-gray-500 text-sm">Subscribing...</p>
      )}

      {status === "done" && (
        <>
          <div className="text-5xl mb-6">✅</div>
          <h1 className="font-heading text-3xl font-black text-gray-900 mb-4">
            You&apos;re back.
          </h1>
          <p className="text-gray-500 text-sm max-w-sm mx-auto mb-8">
            You&apos;re on the list again. The next issue is coming soon.
          </p>
          <a href="/thank-you" className="text-pulse-orange font-semibold text-sm hover:underline">
            Get your 3 free guides
          </a>
        </>
      )}

      {status === "error" && (
        <>
          <div className="text-5xl mb-6">😕</div>
          <h1 className="font-heading text-3xl font-black text-gray-900 mb-4">
            Something went wrong.
          </h1>
          <p className="text-gray-500 text-sm max-w-sm mx-auto mb-8">
            We couldn&apos;t confirm that. The link may have expired. Enter your email on our homepage to get a new one. We send at most one a day.
          </p>
          <a href="/" className="text-pulse-orange font-semibold text-sm hover:underline">
            Go to homepage
          </a>
        </>
      )}
    </div>
  );
}

export default function ResubscribePage() {
  return (
    <div className="min-h-screen flex items-center justify-center px-6 bg-[#FFFFFF]">
      <Suspense fallback={<p className="text-gray-500 text-sm">Loading...</p>}>
        <ResubscribeForm />
      </Suspense>
    </div>
  );
}
