// What visitors are told, and what the weekly email still points at.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../../site/${path}`, import.meta.url), "utf-8");
const count = (text: string, part: string | RegExp) => text.split(part).length - 1;

// Shown to everyone, so it says nothing about who unsubscribed.
const LINE = "Unsubscribed before? Check your email and press the button to come back.";

for (
  const page of [
    "public/home/index.html",
    "public/matilde-mexican-steakhouse-tampa-riverwalk/index.html",
    "public/shaqs-big-chicken-citrus-park/index.html",
  ]
) {
  Deno.test(`${page}: every success box says to check email`, () => {
    const html = read(page);
    const boxes = count(html, `<div class="done" role="status">`);
    assert.ok(boxes > 0);
    assert.equal(count(html, `<p class="access">${LINE}</p>`), boxes);
  });
}

for (const page of ["app/thank-you/page.tsx", "app/share/page.tsx"]) {
  Deno.test(`${page}: says to check email`, () => {
    assert.equal(count(read(page), LINE), 1);
  });
}

Deno.test("the unsubscribe page says that coming back takes the emailed button", () => {
  const page = read("app/unsubscribe/page.tsx");
  assert.ok(!page.includes("sign up again on our homepage"));
  assert.match(page, /press the button in the email we send you/);
});

Deno.test("the weekly email does not send people to the closed Dinner Club", () => {
  assert.ok(!/dinner[- ]?club/i.test(read("lib/newsletter-email.ts")));
});
