// The words and rules of the camera-alert review (the AI check-up's "Review camera alerts"), kept apart from the screen so they can be tested.
import type { AlertReviewStats, CheckerSummary, ReviewSuggestion, Visit } from "./types.ts";

/** What a person can answer about one visit. `species` is the "Change species" picker's answer, which carries the species. */
export type ReviewAnswer = "right" | "change" | "animal" | "not_animal" | "unknown" | "skip";

/** A species name the server will take as "this is right". The server refuses a confirmation of these (400). */
export function isConfirmable(species: string | undefined): boolean {
  return !!species && species !== "not_animal" && species !== "unknown";
}

/** "Species is right" makes sense only for a real species name. */
export function canSayRight(visit: Pick<Visit, "species">): boolean {
  return isConfirmable(visit.species) && visit.species !== "Unidentified animal";
}

/** What each key does. Arrows mirror the swipes: right = right, left = not an animal, up = can't tell, down = skip. */
export function answerForKey(key: string): ReviewAnswer | "open" | null {
  switch (key.length === 1 ? key.toLowerCase() : key) {
    case "ArrowRight": case "y": return "right";
    case "ArrowLeft": case "n": return "not_animal";
    case "ArrowUp": case "t": return "unknown";
    case "ArrowDown": case "s": return "skip";
    case "a": return "animal";
    case "c": return "change";
    case "o": return "open";
    default: return null;
  }
}

/** The swipe a drag of (dx, dy) pixels means, or null while it is short or too diagonal to be sure. */
export function answerForSwipe(dx: number, dy: number, threshold = 80): ReviewAnswer | null {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (Math.max(ax, ay) < threshold || Math.abs(ax - ay) < threshold / 3) return null;
  if (ax > ay) return dx > 0 ? "right" : "not_animal";
  return dy < 0 ? "unknown" : "skip";
}

export interface AlertSummary { totals: string; reviewed: string; unknown: string | null; held: string | null }

const noun = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** What the check-up says about one camera's last days of alerts. These are the reviewed samples, not a false-alert rate over every visit; with no
 * definite verdict on an allowed visit there is nothing to say yet. Null when the plugin sent none (an older server) or the camera had no alerts. */
export function alertSummary(stats: AlertReviewStats | undefined | null): AlertSummary | null {
  if (!stats || !(stats.allowed + stats.held > 0)) return null;
  const n = stats.reviewedAllowed;
  return {
    totals: `${stats.allowed} allowed · ${stats.held} held`,
    reviewed: n > 0 ? `Of ${noun(n, "reviewed alert", "reviewed alerts")}, ${stats.notAnimalAllowed} ${stats.notAnimalAllowed === 1 ? "wasn't an animal" : "weren't animals"}` : "Not enough reviews",
    unknown: stats.unknownAllowed > 0 ? `${stats.unknownAllowed} marked can't tell` : null,
    held: stats.confirmedHeld > 0 ? `${noun(stats.confirmedHeld, "held visit was", "held visits were")} confirmed as animals` : null,
  };
}

export interface CheckerLine { state: CheckerSummary["state"]; title: string; detail: string }

/** What the check-up says about one camera's alert checker: off, still learning from answers, testing itself on new alerts, or on. The numbers are the ones the
 * plugin counted; none is a rate over every visit. Null when the plugin sent none (an older server). */
export function checkerSummary(checker: CheckerSummary | undefined | null): CheckerLine | null {
  if (!checker) return null;
  const { state, learning, trial, passedOn } = checker;
  if (state === "off") return { state, title: "Alert checker is off", detail: "It holds nothing back on this camera." };
  if (state === "active") {
    return { state, title: "Alert checker is on", detail: passedOn
      ? `It holds back what looks like a false alarm. It passed its test with all ${passedOn.real} real animals let through and ${passedOn.held} of ${passedOn.notAnimal} false alarms held.`
      : "It holds back what looks like a false alarm." };
  }
  if (state === "trial") {
    return { state, title: "Alert checker is testing itself", detail: trial
      ? `On new alerts you answered it has seen ${noun(trial.real, "real animal", "real animals")} (none held back) and ${noun(trial.notAnimal, "false alarm", "false alarms")}, ${trial.held} of them held, over ${noun(trial.dates, "day", "days")}. It needs ${trial.needReal} of each over ${trial.needDates} days before it switches on.`
      : "It is checking what it learned against new alerts before it switches on." };
  }
  const real = Math.min(learning.real, learning.need);
  const notAnimal = Math.min(learning.notAnimal, learning.need);
  const detail = checker.droppedBack ? "It switched itself off after holding back a real animal. It keeps learning, and switches on again only after passing a new test."
    : checker.lastTrialEnded?.reason === "expired" ? "Its last test ran out of time before it had enough answers. It will test itself again."
    : checker.lastTrialEnded ? "Its last test held back a real animal, so it was not switched on. It will test itself again on newer answers."
    : real >= learning.need && notAnimal >= learning.need ? "It has enough answers and is getting ready to test itself."
    : `${real} of ${learning.need} real and ${notAnimal} of ${learning.need} not-an-animal answers so far. Reviewing camera alerts teaches it.`;
  return { state, title: "Alert checker is learning", detail };
}

/** Why the plugin put a visit in a pile, in plain words. */
export const WHY_TEXT: Record<NonNullable<ReviewSuggestion["why"]>, string> = {
  brief: "brief sighting",
  fixed_object: "doesn't move, like something fixed",
  person: "a person was there",
  whole_frame: "fills the whole picture, like rain or glare",
  track: "followed for a while and moved",
};

/** What a held-back visit's alert was held for, in a few words; null when it was not held by one of the alert rules. */
export function heldReason(visit: Pick<Visit, "seenAlert">): string | null {
  const reason = visit.seenAlert?.reason;
  return reason === "brief" || reason === "fixed_object" || reason === "person" || reason === "whole_frame" ? WHY_TEXT[reason] : null;
}

export interface ReviewPiles {
  /** Answered one at a time, the uncertain ones first. */
  single: Visit[];
  /** Obvious false alarms: held by a rule (too brief, fixed, a person). Answered together as "Not an animal". */
  notAnimal: Visit[];
  /** Obvious real animals: many frames, travelled, a named species the camera is sure of. Answered together as "Species is right". */
  real: Visit[];
}

/** Splits the open visits into the one-by-one cards and the two groups that can be accepted at once. A visit a person took out of its group (`excluded`)
 * goes back to the one-by-one cards; a group of fewer than two is not worth a group and its visit is answered one by one too. */
export function reviewPiles(queue: readonly Visit[], skipped: ReadonlySet<string>, excluded: ReadonlySet<string>): ReviewPiles {
  const open = queue.filter((visit) => !skipped.has(visit.id));
  const pile = (group: ReviewSuggestion["group"]) => open.filter((visit) => visit.reviewGroup?.group === group && !excluded.has(visit.id));
  let notAnimal = pile("likely_not_animal");
  let real = pile("likely_real").filter(canSayRight);
  if (notAnimal.length < 2) notAnimal = [];
  if (real.length < 2) real = [];
  const grouped = new Set([...notAnimal, ...real].map((visit) => visit.id));
  return { single: open.filter((visit) => !grouped.has(visit.id)), notAnimal, real };
}

/** "4 brief sightings, 2 that don't move" for a group's header. */
export function whySummary(visits: readonly Visit[]): string {
  const counts = new Map<string, number>();
  for (const visit of visits) {
    const why = visit.reviewGroup?.why;
    if (why) counts.set(why, (counts.get(why) ?? 0) + 1);
  }
  return [...counts].map(([why, count]) => `${count} ${WHY_TEXT[why as keyof typeof WHY_TEXT]}`).join(" · ");
}
