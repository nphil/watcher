// Sorts the camera visits waiting for a person's verdict into three piles for the "Review camera alerts" screen, so the obvious ones can be answered
// together and the uncertain ones get the attention. Plain data in, plain data out (no Scrypted code).
import type { TrackSample } from './track';

export type ReviewGroup = 'uncertain' | 'likely_not_animal' | 'likely_real';
// Why a visit is in a pile: one of the alert gate's reasons (alert-gate.ts), or `track` for a long, travelling, well-named visit.
export type ReviewWhy = 'brief' | 'fixed_object' | 'person' | 'whole_frame' | 'track';
export interface ReviewSuggestion { group: ReviewGroup; why?: ReviewWhy }

// A visit looks real when the animal was followed for many frames, moved a good way across the picture, and the camera named a species it is sure of.
export const LIKELY_REAL_FRAMES = 6;
export const LIKELY_REAL_TRAVEL = 0.1;
export const LIKELY_REAL_CONFIDENCE = 0.8;

const GATE_REASONS = new Set<string>(['brief', 'fixed_object', 'person', 'whole_frame']);

// How far the animal's box centre ranged, as a share of the frame, in whichever direction it went furthest.
export function travelOf(frames: readonly Pick<TrackSample, 'boxes'>[]): number {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const frame of frames) {
        let best: { x: number; y: number; w: number; h: number; score?: number } | undefined;
        for (const box of frame.boxes) if (!best || (box.score ?? 0) > (best.score ?? 0)) best = box;
        if (best) { xs.push(best.x + best.w / 2); ys.push(best.y + best.h / 2); }
    }
    if (!xs.length) return 0;
    return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}

export function suggestReview(input: { alertReason?: string; frames: readonly Pick<TrackSample, 'boxes'>[]; species: string; confidence: number | null | undefined }): ReviewSuggestion {
    if (input.alertReason && GATE_REASONS.has(input.alertReason)) return { group: 'likely_not_animal', why: input.alertReason as ReviewWhy };
    const named = !!input.species && input.species !== 'Unidentified animal' && input.species !== 'not_animal' && input.species !== 'unknown';
    if (named && (input.confidence ?? 0) >= LIKELY_REAL_CONFIDENCE && input.frames.length >= LIKELY_REAL_FRAMES && travelOf(input.frames) >= LIKELY_REAL_TRAVEL) return { group: 'likely_real', why: 'track' };
    return { group: 'uncertain' };
}

const ORDER: Record<ReviewGroup, number> = { uncertain: 0, likely_real: 1, likely_not_animal: 2 };

// Uncertain first, then the likely real, then the likely not animals; newest first inside each pile (the input is already newest first).
export function orderForReview<T extends { reviewGroup?: ReviewSuggestion }>(items: readonly T[]): T[] {
    return items.map((item, index) => ({ item, index })).sort((a, b) => ORDER[a.item.reviewGroup?.group ?? 'uncertain'] - ORDER[b.item.reviewGroup?.group ?? 'uncertain'] || a.index - b.index).map(entry => entry.item);
}
