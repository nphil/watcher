import assert from 'node:assert/strict';
import test from 'node:test';
import { orderForReview, suggestReview, travelOf } from '../src/review-groups.ts';

const walk = count => Array.from({ length: count }, (_, i) => ({ boxes: [{ x: 0.1 + i * 0.05, y: 0.5, w: 0.1, h: 0.1, score: 0.9 }] }));
const parked = count => Array.from({ length: count }, () => ({ boxes: [{ x: 0.5, y: 0.5, w: 0.1, h: 0.1, score: 0.9 }] }));

test('what the alert gate held back is likely not an animal, with its reason', () => {
    for (const reason of ['brief', 'fixed_object', 'person']) {
        assert.deepEqual(suggestReview({ alertReason: reason, frames: walk(10), species: 'Raccoon', confidence: 0.95 }), { group: 'likely_not_animal', why: reason });
    }
});

test('many frames, real travel and a confidently named species is likely real', () => {
    assert.deepEqual(suggestReview({ alertReason: 'allowed', frames: walk(8), species: 'Raccoon', confidence: 0.9 }), { group: 'likely_real', why: 'track' });
});

test('anything short of all of that stays uncertain', () => {
    assert.equal(suggestReview({ frames: walk(4), species: 'Raccoon', confidence: 0.95 }).group, 'uncertain', 'few frames');
    assert.equal(suggestReview({ frames: parked(10), species: 'Raccoon', confidence: 0.95 }).group, 'uncertain', 'did not travel');
    assert.equal(suggestReview({ frames: walk(10), species: 'Unidentified animal', confidence: 0.95 }).group, 'uncertain', 'no species');
    assert.equal(suggestReview({ frames: walk(10), species: 'Raccoon', confidence: 0.6 }).group, 'uncertain', 'unsure');
    assert.equal(suggestReview({ frames: walk(10), species: 'Raccoon', confidence: null }).group, 'uncertain');
});

test('travel is the furthest the box centre ranged in either direction', () => {
    assert.ok(Math.abs(travelOf(walk(5)) - 0.2) < 1e-9);
    assert.equal(travelOf([]), 0);
});

test('the uncertain come first, then likely real, then likely not, each keeping its order', () => {
    const items = [
        { id: 'a', reviewGroup: { group: 'likely_not_animal' } }, { id: 'b', reviewGroup: { group: 'uncertain' } }, { id: 'c', reviewGroup: { group: 'likely_real' } },
        { id: 'd' }, { id: 'e', reviewGroup: { group: 'likely_not_animal' } },
    ];
    assert.deepEqual(orderForReview(items).map(item => item.id), ['b', 'd', 'c', 'a', 'e']);
});
