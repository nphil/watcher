// Deciding who a face is. Pure arithmetic on vectors: no database, no pictures.
//
// The rule (from the offline tests on five months of saved doorbell faces, README "How it decides"):
//   - A face is compared with each enrolled person's reference photos. A person's score is the mean of their top 3 similarities
//     (fewer photos: the mean of what they have), so one lucky photo cannot carry a person and one odd photo cannot sink them.
//   - The best person is named only if their score is above a threshold AND ahead of the second-best person by a margin.
//     Relatives look alike to the model; the margin is what stops one relative being called by another's name.
//   - Nothing spreads by itself: a new photo never becomes a reference unless a person confirms it.
//   - A visit gets ONE name, by vote over its pictures.

export interface MatchSettings {
    /** Lowest score a person needs to be named. */
    threshold: number;
    /** How far the best person's score must be ahead of the next person's. */
    margin: number;
    /** How many of a person's best similarities are averaged. */
    topK: number;
}

export const DEFAULT_MATCH: MatchSettings = { threshold: 0.275, margin: 0.05, topK: 3 };

export interface PersonVectors {
    personId: string;
    vectors: readonly Float32Array[];
}

export interface PersonScore {
    personId: string;
    score: number;
}

/** Dot product. Vectors are unit length, so this is the cosine similarity. */
export function similarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
    return sum;
}

/** Every person with at least one reference, best first. */
export function scorePeople(embedding: ArrayLike<number>, people: readonly PersonVectors[], topK: number): PersonScore[] {
    const scores: PersonScore[] = [];
    for (const person of people) {
        if (!person.vectors.length) continue;
        const sims = person.vectors.map(vector => similarity(embedding, vector)).sort((a, b) => b - a);
        const used = sims.slice(0, Math.max(1, topK));
        scores.push({ personId: person.personId, score: used.reduce((a, b) => a + b, 0) / used.length });
    }
    return scores.sort((a, b) => b.score - a.score);
}

export type FaceDecision =
    | { kind: 'named'; personId: string; score: number; second: number }
    | { kind: 'no_match'; score: number }
    | { kind: 'ambiguous'; score: number; second: number };

/** Decides one face from the sorted scores of `scorePeople`. */
export function decideFace(scores: readonly PersonScore[], settings: MatchSettings): FaceDecision {
    if (!scores.length) return { kind: 'no_match', score: 0 };
    const best = scores[0];
    const second = scores.length > 1 ? scores[1].score : -1;
    if (best.score < settings.threshold) return { kind: 'no_match', score: best.score };
    // A single enrolled person has nobody to be confused with; the threshold alone decides.
    if (scores.length > 1 && best.score - second < settings.margin) return { kind: 'ambiguous', score: best.score, second };
    return { kind: 'named', personId: best.personId, score: best.score, second };
}

/**
 * Whether an unnamed visit showed a stranger: a face good enough to compare that looked like nobody enrolled (best score under
 * `below`). A visit with no usable face says nothing about who it was, and a face that scored close to someone enrolled is more
 * likely that person seen badly than a stranger. `score` is null for a face that was never compared.
 */
export function sawStranger(faces: readonly { status: string; score: number | null }[], below: number): boolean {
    let stranger = false;
    for (const face of faces) {
        if (face.score === null) continue;
        if (face.status !== 'no_match' || face.score >= below) return false;
        stranger = true;
    }
    return stranger;
}

/** What one picture of a visit came to. */
export type FrameVerdict =
    | { kind: 'named'; personId: string; score: number }
    | { kind: 'ambiguous' }
    | { kind: 'no_match' }
    | { kind: 'night' }
    | { kind: 'low_quality' }
    | { kind: 'no_face' };

export type VisitVerdict =
    | { named: true; personId: string; confidence: number; votes: number }
    | { named: false; reason: 'night' | 'low_quality' | 'no_face' | 'no_match' | 'ambiguous' };

/**
 * One name per visit. The person with the most votes wins, but only with strictly more votes than anyone else: a tie, or two people
 * each seen, is "ambiguous" rather than a guess. With no named picture the reason is the most informative one the pictures had:
 * a real comparison that failed beats night, which beats a poor face, which beats no face at all.
 */
export function decideVisit(frames: readonly FrameVerdict[]): VisitVerdict {
    const votes = new Map<string, { count: number; total: number }>();
    for (const frame of frames) {
        if (frame.kind !== 'named') continue;
        const entry = votes.get(frame.personId) ?? { count: 0, total: 0 };
        entry.count++;
        entry.total += frame.score;
        votes.set(frame.personId, entry);
    }
    if (votes.size) {
        const ranked = [...votes.entries()].sort((a, b) => b[1].count - a[1].count || b[1].total / b[1].count - a[1].total / a[1].count);
        const [winner, top] = ranked[0];
        if (ranked.length === 1 || top.count > ranked[1][1].count) {
            return { named: true, personId: winner, confidence: top.total / top.count, votes: top.count };
        }
        return { named: false, reason: 'ambiguous' };
    }
    const kinds = new Set(frames.map(frame => frame.kind));
    for (const reason of ['ambiguous', 'no_match', 'night', 'low_quality'] as const) {
        if (kinds.has(reason)) return { named: false, reason };
    }
    return { named: false, reason: 'no_face' };
}
