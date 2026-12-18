// Holds a new camera visit's alert back until there is evidence it is an animal worth waking someone for. It depends on no Scrypted code on
// purpose (main.ts and the bench import it, and the unit tests drive it directly with fakes).
//
// What it decides, once per visit, after the camera's own alert setting and the alert checker have let the alert through:
//   1. `brief`        the visit never reached `minFrames` detection frames with a box (a raindrop, an insect in the IR light, one odd frame).
//                     One exception, the clear sighting: a visit that ended short still alerts when the detector AND the wildlife classifier
//                     were both sure of it (an animal that walked out of the picture, or sat still so the recorder stopped looking).
//   2. `fixed_object` the animal box does not move and sits where, and as big as, the non-moving boxes of several earlier visits on this
//                     camera did (a bucket, a plant, a tree trunk).
//   3. `person`       the NVR saw a person overlapping the animal's box at about the same time (a person mislabelled as an animal).
//   4. `whole_frame`  the box covers most of the picture (rain, haze or glare across the lens; no animal is that big).
// Anything else is allowed. The visit is stored either way; the reason is kept in `seenAlert.reason`, and `visit_new` (the only event Home
// Assistant announces from) is published when the decision is made, so a held-back visit never reaches a phone.

import type { SeenAlert, Visit } from './store';
import type { TrackSample } from './track';

export const DEFAULT_ALERT_MIN_FRAMES = 3;
export const MAX_ALERT_MIN_FRAMES = 20;
// No animal detection for this long ends a visit (the same 5 s window that folds detections into one visit, seen.ts).
export const GATE_QUIET_MS = 5_000;
// A visit that is still undecided this long after it was made is decided with what it has.
export const GATE_MAX_WAIT_MS = 60_000;

// A box "does not move" when its centre stays inside this share of the frame, in both directions, over every frame of the visit.
export const STILL_TRAVEL = 0.015;
// Two non-moving boxes are the same fixed object when their centres are this close (share of the frame) and each side is within this ratio.
export const MATCH_CENTRE = 0.03;
export const MATCH_SIZE_RATIO = 1.3;
// Earlier visits that must have had a matching non-moving box before a box counts as a fixed object, and how far back they are looked for.
export const FIXED_EARLIER_VISITS = 3;
export const FIXED_WINDOW_MS = 30 * 86_400_000;
// A person counts when their box covers at least this share of the animal's box in a frame within PERSON_WINDOW_MS of the person's own.
export const PERSON_COVER = 0.5;
export const PERSON_WINDOW_MS = 1_500;
const PERSON_KEEP_MS = 120_000;
const PERSON_KEEP_MAX = 600;
// A box whose median size is at least this share of the picture is not an animal. The largest real animal box in seven weeks of stored visits
// was 8% of the frame; rain streaks and lens glare were 70 to 100%.
export const WHOLE_FRAME_AREA = 0.5;
// A clear sighting: the detector's score for the animal and the classifier's score for its species. Measured on the short visits of
// 30 Oct to 18 Dec 2026 that had both scores: 6 of 8 real animals pass, none of the 3 false ones (their detector scores were 0.70 to 0.75).
export const CLEAR_SCORE = 0.8;
export const CLEAR_LABEL_SCORE = 0.6;

export type GateReason = 'brief' | 'fixed_object' | 'person' | 'whole_frame';
export type GateVerdict = { state: 'wait' } | { state: 'allow' } | { state: 'hold'; reason: GateReason };

type Box = { x: number; y: number; w: number; h: number; score?: number };
export type GateFrame = Pick<TrackSample, 't'> & { boxes: readonly Box[] };

// The box a frame is about: the surest animal in it.
function mainBox(frame: GateFrame): Box | undefined {
    let best: Box | undefined;
    for (const box of frame.boxes) if (!best || (box.score ?? 0) > (best.score ?? 0)) best = box;
    return best;
}

export interface BoxSignature { x: number; y: number; w: number; h: number; still: boolean; frames: number }

function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Where a visit's animal sat (the median box) and whether it stayed there. undefined when no frame has a box.
export function signatureOf(frames: readonly GateFrame[]): BoxSignature | undefined {
    const boxes = frames.map(mainBox).filter((box): box is Box => !!box);
    if (!boxes.length) return undefined;
    const cx = boxes.map(box => box.x + box.w / 2);
    const cy = boxes.map(box => box.y + box.h / 2);
    const still = Math.max(...cx) - Math.min(...cx) <= STILL_TRAVEL && Math.max(...cy) - Math.min(...cy) <= STILL_TRAVEL;
    return { x: median(boxes.map(box => box.x)), y: median(boxes.map(box => box.y)), w: median(boxes.map(box => box.w)), h: median(boxes.map(box => box.h)), still, frames: boxes.length };
}

// The same place and the same size.
export function sameObject(a: BoxSignature, b: BoxSignature): boolean {
    if (a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return false;
    const near = Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) <= MATCH_CENTRE && Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) <= MATCH_CENTRE;
    const ratio = (p: number, q: number) => Math.max(p, q) / Math.min(p, q);
    return near && ratio(a.w, b.w) <= MATCH_SIZE_RATIO && ratio(a.h, b.h) <= MATCH_SIZE_RATIO;
}

// A box that does not move and matches the non-moving boxes of at least `needed` earlier visits (one signature per visit). One frame cannot
// show that a box does not move, so `minFrames` is 2 unless the caller has another reason to doubt a single frame.
export function isFixedObject(current: BoxSignature | undefined, earlier: readonly (BoxSignature | undefined)[], needed = FIXED_EARLIER_VISITS, minFrames = 2): boolean {
    if (!current || !current.still || current.frames < minFrames) return false;
    let count = 0;
    for (const other of earlier) if (other && other.still && sameObject(current, other) && ++count >= needed) return true;
    return false;
}

export interface PersonSample { t: number; boxes: readonly Box[] }

function covered(animal: Box, person: Box): number {
    const width = Math.min(animal.x + animal.w, person.x + person.w) - Math.max(animal.x, person.x);
    const height = Math.min(animal.y + animal.h, person.y + person.h) - Math.max(animal.y, person.y);
    const area = animal.w * animal.h;
    return width > 0 && height > 0 && area > 0 ? (width * height) / area : 0;
}

// Did a person stand where the animal was? In at least one frame, and in at least a third of the frames.
export function personOverlaps(frames: readonly GateFrame[], persons: readonly PersonSample[]): boolean {
    if (!frames.length || !persons.length) return false;
    let hits = 0;
    for (const frame of frames) {
        const near = persons.filter(person => Math.abs(person.t - frame.t) <= PERSON_WINDOW_MS);
        if (near.some(person => frame.boxes.some(animal => person.boxes.some(box => covered(animal, box) >= PERSON_COVER)))) hits++;
    }
    return hits >= Math.max(1, Math.ceil(frames.length / 3));
}

export interface Sighting { species: string; score?: number | null; labelScore?: number | null }

// Both models were sure: the detector of an animal, the classifier of which one.
export function isClearSighting(sighting: Sighting | undefined): boolean {
    if (!sighting || !sighting.species || sighting.species === 'Unidentified animal') return false;
    return (sighting.score ?? 0) >= CLEAR_SCORE && (sighting.labelScore ?? 0) >= CLEAR_LABEL_SCORE;
}

export interface GateInput {
    frames: readonly GateFrame[];
    minFrames: number;
    // The visit has no more activity coming: an undecided visit below `minFrames` is `brief`.
    ended: boolean;
    persons: readonly PersonSample[];
    // Signatures of the camera's earlier visits; only asked for when the visit's own box does not move.
    earlier: () => readonly (BoxSignature | undefined)[];
    // The visit is a clear sighting (isClearSighting): it may alert although it ended short.
    clear?: boolean;
}

export function decideGate(input: GateInput): GateVerdict {
    if (personOverlaps(input.frames, input.persons)) return { state: 'hold', reason: 'person' };
    const own = signatureOf(input.frames);
    const wholeFrame = !!own && own.w * own.h >= WHOLE_FRAME_AREA;
    if (input.frames.length < Math.max(1, input.minFrames)) {
        if (!input.ended) return { state: 'wait' };
        // A short visit is only let through when nothing else speaks against it; with one frame, a box where still boxes keep turning up counts.
        if (input.clear && own && !wholeFrame && !isFixedObject(own, input.earlier(), FIXED_EARLIER_VISITS, 1)) return { state: 'allow' };
        return { state: 'hold', reason: 'brief' };
    }
    if (wholeFrame) return { state: 'hold', reason: 'whole_frame' };
    if (own?.still && own.frames >= 2 && isFixedObject(own, input.earlier())) return { state: 'hold', reason: 'fixed_object' };
    return { state: 'allow' };
}

// The person detections of the last two minutes, per camera, in memory only: the animals of a visit are known up to 30 s after they first
// appeared, and a person is looked for around each of their frames.
export class PersonMemory {
    private readonly byCamera = new Map<string, PersonSample[]>();

    note(cameraId: string, sample: PersonSample): void {
        let list = this.byCamera.get(cameraId);
        if (!list) {
            list = [];
            this.byCamera.set(cameraId, list);
        }
        list.push(sample);
        const young = list.findIndex(item => sample.t - item.t <= PERSON_KEEP_MS);
        if (young > 0) list.splice(0, young);
        if (list.length > PERSON_KEEP_MAX) list.splice(0, list.length - PERSON_KEEP_MAX);
    }

    near(cameraId: string, from: number, to: number): PersonSample[] {
        return (this.byCamera.get(cameraId) ?? []).filter(item => item.t >= from && item.t <= to);
    }

    forget(cameraId: string): void {
        this.byCamera.delete(cameraId);
    }
}

export interface GatePorts {
    now(): number;
    minFrames(): number;
    // The detection frames the visit has so far, oldest first.
    frames(visitId: string): readonly GateFrame[];
    // The frames of every earlier visit of the camera (one list per visit) that a person did not call a real animal.
    earlier(cameraId: string, before: number, since: number, exceptId: string): readonly (readonly GateFrame[])[];
    persons(cameraId: string, from: number, to: number): readonly PersonSample[];
    // What the models made of the visit so far (undefined when it is gone).
    sighting(visitId: string): Sighting | undefined;
    // Stores the decision on the visit and returns the visit as stored (undefined when it is gone).
    setAlert(visitId: string, alert: SeenAlert): Visit | undefined;
    // The visit's decision is made: tell the world about the new visit (publish `visit_new`).
    announce(visit: Visit): void;
    schedule(run: () => void, ms: number): () => void;
    warn(message: string): void;
}

interface Waiting { cameraId: string; startedAt: number; madeAt: number; lastActivityAt: number; cancel?: () => void }

// Visits whose alert is still being decided. Everything is synchronous apart from the timers, so a decision cannot interleave with another.
export class AlertGate {
    private readonly ports: GatePorts;
    private readonly waiting = new Map<string, Waiting>();

    constructor(ports: GatePorts) {
        this.ports = ports;
    }

    has(visitId: string): boolean {
        return this.waiting.has(visitId);
    }

    get size(): number {
        return this.waiting.size;
    }

    // Takes over a visit that was saved with `seenAlert.reason: 'pending'`. `ended` says no more detections will come (a visit found after a
    // restart, or a test); otherwise it waits for frames, and is decided when `minFrames` are in or the animal has been gone for GATE_QUIET_MS.
    // `lastSeenAt` is when the camera's newest animal detection ARRIVED (this clock, not the detection's own timestamp); without it the quiet
    // time counts from now. Detections arrive seconds after their timestamps and a visit is made seconds after its first detection, so a quiet
    // time counted from frame timestamps would run out before the animal's next frames could get here.
    hold(visit: Pick<Visit, 'id' | 'startedAt'> & { camera: { id: string } }, options: { ended?: boolean; lastSeenAt?: number } = {}): void {
        const now = this.ports.now();
        const entry: Waiting = { cameraId: visit.camera.id, startedAt: visit.startedAt, madeAt: now, lastActivityAt: Math.min(now, options.lastSeenAt ?? now) };
        this.waiting.set(visit.id, entry);
        this.settle(visit.id, options.ended === true || now - entry.lastActivityAt >= GATE_QUIET_MS);
    }

    // An animal detection arrived inside this visit: it is still there, and a frame may have been added.
    activity(visitId: string): void {
        const entry = this.waiting.get(visitId);
        if (!entry) return;
        entry.lastActivityAt = this.ports.now();
        this.settle(visitId, false);
    }

    dispose(): void {
        for (const entry of this.waiting.values()) entry.cancel?.();
        this.waiting.clear();
    }

    private arm(visitId: string, entry: Waiting): void {
        entry.cancel?.();
        const now = this.ports.now();
        const wait = Math.min(entry.lastActivityAt + GATE_QUIET_MS, entry.madeAt + GATE_MAX_WAIT_MS) - now;
        entry.cancel = this.ports.schedule(() => this.settle(visitId, true), Math.max(0, wait));
    }

    private settle(visitId: string, ended: boolean): void {
        const entry = this.waiting.get(visitId);
        if (!entry) return;
        let verdict: GateVerdict;
        try {
            const frames = this.ports.frames(visitId);
            const from = Math.min(entry.startedAt, frames.length ? frames[0].t : entry.startedAt) - PERSON_WINDOW_MS;
            const to = Math.max(this.ports.now(), frames.length ? frames[frames.length - 1].t : 0) + PERSON_WINDOW_MS;
            verdict = decideGate({
                frames, ended: ended || this.ports.now() - entry.madeAt >= GATE_MAX_WAIT_MS, minFrames: this.ports.minFrames(),
                persons: this.ports.persons(entry.cameraId, from, to),
                clear: isClearSighting(this.ports.sighting(visitId)),
                earlier: () => this.ports.earlier(entry.cameraId, entry.startedAt, entry.startedAt - FIXED_WINDOW_MS, visitId).map(list => signatureOf(list)),
            });
        } catch (error) {
            // A problem in the rules must never swallow a sighting: it is decided as it was before the rules existed.
            this.ports.warn(`The alert gate could not judge visit ${visitId}, so its alert is allowed: ${String(error)}`);
            verdict = { state: 'allow' };
        }
        if (verdict.state === 'wait') {
            this.arm(visitId, entry);
            return;
        }
        entry.cancel?.();
        this.waiting.delete(visitId);
        const alert: SeenAlert = verdict.state === 'allow' ? { allowed: true, reason: 'allowed' } : { allowed: false, reason: verdict.reason };
        try {
            const visit = this.ports.setAlert(visitId, alert);
            if (visit) this.ports.announce(visit);
        } catch (error) {
            this.ports.warn(`The alert gate could not save its decision for visit ${visitId}: ${String(error)}`);
        }
    }
}
