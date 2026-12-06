import { NextResponse } from "next/server";

// Dinner Club signups are closed: the announced dinner has passed and no new one
// is set. This saves nothing and sends nothing, whatever is posted to it. The
// earlier version of this file brings signups back.
export async function POST() {
  return NextResponse.json({ error: "Dinner Club signups are closed." }, { status: 410 });
}
