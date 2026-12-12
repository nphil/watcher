#!/usr/bin/env node
// The People tab: recent visits and their filters, the teaching flow (a known person, someone new, a night picture that is not kept as a reference photo),
// the manager (photos, rename, merge, delete a person) and the settings (cameras, naming at night, an alert choice per camera).
//   taskset -c 0-4,8-12 nice -n 15 node dev/smoke/fixture-people.mjs [--size 390x844] [--theme flat-light]
// Needs `node dev/build.mjs` first. Screenshots go to /tmp/kestrel-people (OUT=... changes it). The fake server is dev/people-fixtures.ts (made-up people and faces).
process.env.OUT ??= "/tmp/kestrel-people";
const { runSmoke } = await import("./lib/fixture.mjs");

const read = (deep) => {
  const tab = deep(window.__panelRoot(), "kestrel-people").find((el) => window.__shown(el));
  if (!tab) return null;
  const inside = tab.shadowRoot;
  const text = (node) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
  const label = (el) => el.label ?? el.getAttribute("label") ?? "";
  const sheet = (layer) => { const el = inside.querySelector(`kestrel-lu-sheet[layer="${layer}"]`); return el?.hasAttribute("open") ? el : null; };
  const visit = sheet("person-visit");
  const person = sheet("person");
  return {
    cards: [...inside.querySelectorAll(".visit")].map((card) => text(card.querySelector("strong"))),
    chips: [...inside.querySelectorAll(".visit kestrel-lu-chip")].map(label),
    rows: [...inside.querySelectorAll(".row strong")].map(text),
    cams: [...inside.querySelectorAll(".cam h3")].map(text),
    state: text(inside.querySelector("kestrel-lu-state")),
    visit: visit && { heading: visit.heading, faces: visit.querySelectorAll(".face").length, buttons: [...visit.querySelectorAll("kestrel-lu-button")].map(label), problem: text(visit.querySelector(".problem")) },
    person: person && { heading: person.heading, sub: person.subheading, photos: person.querySelectorAll(".photo").length, buttons: [...person.querySelectorAll("kestrel-lu-button")].map(label), problem: text(person.querySelector(".problem")) },
    segments: [...inside.querySelectorAll(".cam kestrel-lu-segmented")].map((seg) => `${seg.label}=${seg.value}`),
    overflow: document.documentElement.scrollWidth - innerWidth,
  };
};

await runSmoke("fixture-people", async (fx) => {
  const { page } = fx;
  const state = () => fx.ev(read);
  const until = (test, timeout = 6000) => fx.poll(async () => { const s = await state(); return s && test(s) ? s : null; }, { timeout });
  const toast = () => fx.ev((deep) => deep(document, "kestrel-lu-toast, [role=status]").map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim()).join(" | "));
  const inTab = (selector) => page.locator(`kestrel-people ${selector}`);
  const press = (name) => page.getByRole("button", { name }).first().click({ timeout: 5000 });
  const section = (name) => page.getByRole("radio", { name }).first().click({ timeout: 5000 });
  // A choice of more than three options is a native select in a narrow container (the phone), and radios elsewhere.
  const choose = async (group, name) => {
    const box = page.locator(`kestrel-lu-segmented[label="${group}"]`).first();
    if (await box.locator("select").first().isVisible()) await box.locator("select").selectOption({ label: name });
    else await box.getByRole("radio", { name }).click({ timeout: 5000 });
  };

  // ---- recent visits and the filters ----------------------------------------------------------------------------------------
  await fx.open("/kestrel/people");
  let s = await until((x) => x.cards.length > 0, 12000);
  await fx.check("the recent visits are listed, newest first", s?.cards.length === 8 && s.cards[0] === "Alex", JSON.stringify(s?.cards));
  await fx.check("unknown people are marked", s.chips.filter((c) => c === "Unknown").length === 4, JSON.stringify(s.chips));
  await fx.check("the page does not scroll sideways", s.overflow <= 0, `${s.overflow}px`);
  await fx.shot("visits");
  await choose("Show visits", fx.width < 400 ? "To review (6)" : "To review");
  s = await until((x) => x.cards.length === 6);
  await fx.check("To review lists the unanswered visits", s.cards.length === 6, JSON.stringify(s.cards));

  // ---- teaching: someone new ------------------------------------------------------------------------------------------------
  await inTab(".visit").nth(1).click({ timeout: 5000 }); // v2: nobody Kestrel knows, one poor face
  s = await until((x) => x.visit?.faces === 2);
  await fx.check("the visit sheet shows the faces and the answers", s.visit.heading === "Unknown person" && ["This is Alex", "This is Sam", "Someone new", "Not a face", "Don't know"].every((b) => s.visit.buttons.includes(b)), JSON.stringify(s.visit));
  await fx.settle(700);
  await fx.shot("teach");
  await press("Someone new");
  await page.getByLabel("Name of the new person").fill("Casey");
  await press("Save");
  let said = "";
  await fx.poll(async () => { said = await toast(); return /Saved: Casey/.test(said); }, { timeout: 5000 });
  await fx.check("a new person is saved and named in the toast", /Saved: Casey/.test(said), said);
  s = await until((x) => x.visit?.heading === "Alex");
  await fx.check("the next visit to review opens by itself", s.visit?.heading === "Alex", JSON.stringify(s.visit?.heading));

  // ---- teaching: a night picture is named but not kept as a reference photo ---------------------------------------------------------------
  await page.keyboard.press("Escape");
  await fx.settle(500);
  await inTab(".visit").filter({ hasText: "Driveway" }).first().click({ timeout: 5000 });
  s = await until((x) => x.visit?.buttons.includes("This is Sam"));
  await press("This is Sam");
  await fx.poll(async () => { said = await toast(); return /night-vision/.test(said); }, { timeout: 5000 });
  await fx.check("a face too poor to be a reference photo says so", /night-vision/.test(said) && /isn't kept/.test(said), said);
  await fx.settle(300);
  await fx.shot("refused");
  await page.keyboard.press("Escape");
  await fx.settle(500);

  // ---- the manager ------------------------------------------------------------------------------------------------------------
  await section("People");
  s = await until((x) => x.rows.length >= 3);
  await fx.check("every person is listed", ["Alex", "Casey", "Jordan", "Sam"].every((name) => s.rows.includes(name)), JSON.stringify(s.rows));
  await fx.shot("people");
  await inTab(".row").filter({ hasText: "Sam" }).first().click({ timeout: 5000 });
  s = await until((x) => x.person?.heading === "Sam" && x.person.photos >= 3);
  await fx.check("a person shows every reference photo", s.person.photos === 3, JSON.stringify(s.person));
  await fx.settle(700);
  await fx.shot("person");
  await inTab(".photo").first().click({ timeout: 5000 });
  await press("Delete this photo");
  await press("Delete photo");
  s = await until((x) => x.person?.photos === 2);
  await fx.check("a photo can be deleted, after a second tap", s.person.photos === 2, JSON.stringify(s.person));
  await page.getByLabel("Name", { exact: true }).fill("Sam R");
  await press("Save name");
  s = await until((x) => x.person?.heading === "Sam R");
  await fx.check("a person can be renamed", s.person.heading === "Sam R", s.person.heading);
  await page.getByLabel("Merge into").selectOption({ label: "Alex" });
  await press("Merge");
  await fx.settle(300);
  await fx.shot("merge-ask");
  await press("Merge into Alex");
  s = await until((x) => !x.person);
  await fx.check("a merge removes the merged person from the list", !s.rows.includes("Sam R") && s.rows.includes("Alex"), JSON.stringify(s.rows));
  await inTab(".row").filter({ hasText: "Jordan" }).first().click({ timeout: 5000 });
  await until((x) => x.person?.heading === "Jordan");
  await press("Delete person");
  await press("Delete Jordan");
  s = await until((x) => !x.person && !x.rows.includes("Jordan"));
  await fx.check("a person can be deleted", !s.rows.includes("Jordan"), JSON.stringify(s.rows));

  // ---- settings --------------------------------------------------------------------------------------------------------------------
  await section("Settings");
  s = await until((x) => x.cams.length >= 3);
  await fx.check("each camera has its own alert choice, Off unless chosen", s.segments.includes("Back door alerts=off") && s.segments.includes("Front door alerts=unknown"), JSON.stringify(s.segments));
  await fx.shot("settings");
  await choose("Back door alerts", "All");
  s = await until((x) => x.segments.includes("Back door alerts=all"));
  await fx.check("an alert choice is saved", !!s, "");
  await choose("Watch Driveway", "On");
  s = await until((x) => x.segments.includes("Watch Driveway=on"));
  await fx.check("a camera can be switched on", !!s, "");
  await choose("Name people at night", "On");
  s = await until((x) => x.segments.includes("Name people at night=on"));
  await fx.check("naming at night can be switched on", !!s, "");
  await fx.check("the settings page does not scroll sideways", s.overflow <= 0, `${s.overflow}px`);
});
