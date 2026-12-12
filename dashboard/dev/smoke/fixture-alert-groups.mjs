#!/usr/bin/env node
// "Review camera alerts", the obvious visits as groups: one uncertain card first, a "Probably not animals" group and a "Probably real animals" group
// that are each accepted with one tap, a visit taken out of a group, a group answer undone, and a save that fails halfway.
//   taskset -c 0-4,8-12 nice -n 15 node dev/smoke/fixture-alert-groups.mjs [--size 390x844] [--theme flat-light]
// Needs `node dev/build.mjs` first. Screenshots go to /tmp/kestrel-alert-groups (OUT=... changes it). The visits come from dev/harness.ts (`?alerts=groups`).
process.env.OUT ??= "/tmp/kestrel-alert-groups";
const { runSmoke } = await import("./lib/fixture.mjs");

const read = (deep) => {
  const card = deep(window.__panelRoot(), "kestrel-alert-review").find((el) => window.__shown(el));
  if (!card) return null;
  const inside = card.shadowRoot;
  const text = (node) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
  const label = (el) => el.label ?? el.getAttribute("label") ?? "";
  return {
    who: text(inside.querySelector(".who strong")),
    groups: [...inside.querySelectorAll(".group")].map((g) => ({ title: text(g.querySelector("h4")), why: text(g.querySelector(".why")), thumbs: g.querySelectorAll(".thumb").length, out: g.querySelectorAll(".thumb.out").length, button: label(g.querySelector("kestrel-lu-button")) })),
    chips: [...inside.querySelectorAll("kestrel-lu-chip")].map(label),
    overflow: document.documentElement.scrollWidth - innerWidth,
  };
};

await runSmoke("fixture-alert-groups", async (fx) => {
  const { page } = fx;
  const state = () => fx.ev(read);
  const until = (test) => fx.poll(async () => { const s = await state(); return s && test(s) ? s : null; }, { timeout: 6000 });
  const toast = () => fx.ev((deep) => deep(document, "kestrel-lu-toast, [role=status]").map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim()).join(" | "));
  await fx.open("/kestrel/insights?alerts=groups");
  await fx.poll(() => fx.ev((deep) => deep(window.__panelRoot(), "kestrel-lu-button").some((b) => (b.label ?? "") === "Review camera alerts" && window.__shown(b))), { timeout: 12000 });
  await page.getByRole("button", { name: "Review camera alerts" }).first().click({ timeout: 5000 });

  let s = await until((x) => x.who === "Eastern Gray Squirrel");
  await fx.check("the uncertain visit is the card, and the two groups sit with it", s?.groups.length === 2 && s.groups[0].title === "Probably not animals · 3" && s.groups[1].title === "Probably real animals · 2", JSON.stringify(s?.groups.map((g) => g.title)));
  await fx.check("the first group says why", /brief sighting/.test(s.groups[0].why) && /person/.test(s.groups[0].why), s.groups[0].why);
  await fx.check("the card counts only what is answered one by one", s.chips.includes("1 to go"), JSON.stringify(s.chips));
  await fx.check("the page does not scroll sideways", s.overflow <= 0, `${s.overflow}px`);
  await fx.shot("groups");

  // Taking a visit out of a group leaves it for a card of its own.
  await page.locator("kestrel-alert-review .group").first().locator(".thumb").first().click({ timeout: 5000 });
  s = await until((x) => x.groups[0]?.title === "Probably not animals · 2");
  await fx.check("a tap on a picture takes it out of the group", !!s, JSON.stringify(s?.groups.map((g) => g.title)));
  await fx.check("and the card count grows", s.chips.includes("2 to go"), JSON.stringify(s.chips));

  // The whole group in one answer, then undone.
  await page.getByRole("button", { name: "Not an animal: all 2" }).first().click({ timeout: 5000 });
  s = await until((x) => x.groups.length === 1);
  await fx.check("accepting the group answers its two visits and leaves the other group", s.groups[0].title === "Probably real animals · 2", JSON.stringify(s.groups.map((g) => g.title)));
  const said = await toast();
  await fx.check("the toast counts them", /Marked as not an animal: 2 visits/.test(said), said);
  await page.getByRole("button", { name: "Undo" }).first().click({ timeout: 5000 });
  s = await until((x) => x.groups.length === 2);
  await fx.check("undo brings the whole group back", s.groups[0].title === "Probably not animals · 2", JSON.stringify(s.groups.map((g) => g.title)));
  await fx.shot("undone");

  await page.getByRole("button", { name: "Species is right: all 2" }).first().click({ timeout: 5000 });
  s = await until((x) => x.groups.length === 1);
  await fx.check("the real group is accepted as right", s.groups[0].title === "Probably not animals · 2", JSON.stringify(s.groups.map((g) => g.title)));
});
