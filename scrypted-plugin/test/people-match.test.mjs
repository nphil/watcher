import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_MATCH, decideFace, decideVisit, scorePeople, similarity } from '../src/people/match.ts';
import { axis, between } from './people-fakes.mjs';

const people = (...entries) => entries.map(([personId, ...vectors]) => ({ personId, vectors }));

test('a person scores as the mean of their best three similarities, so one lucky or one odd photo does not decide', () => {
    const probe = axis(0);
    const lucky = [axis(0), axis(1), axis(1), axis(1)];
    const solid = [between(0, 1, 0.6), between(0, 1, 0.6), between(0, 1, 0.6)];
    const [first, second] = scorePeople(probe, people(['lucky', ...lucky], ['solid', ...solid]), 3);
    assert.equal(first.personId, 'solid');
    assert.ok(Math.abs(first.score - 0.6) < 1e-6);
    assert.ok(Math.abs(second.score - 1 / 3) < 1e-6);
    assert.equal(scorePeople(probe, people(['nobody']), 3).length, 0, 'a person without photos is not a candidate');
    assert.equal(similarity([1, 2, 3], [4, 5, 6]), 32);
});

test('named only above the threshold AND ahead of the next person by the margin', () => {
    const { threshold, margin } = DEFAULT_MATCH;
    assert.equal(threshold, 0.275);
    assert.equal(margin, 0.05);
    const decide = scores => decideFace(scores.map(([personId, score]) => ({ personId, score })), DEFAULT_MATCH);
    assert.deepEqual(decide([['a', 0.5], ['b', 0.1]]), { kind: 'named', personId: 'a', score: 0.5, second: 0.1 });
    assert.equal(decide([['a', 0.27], ['b', 0.0]]).kind, 'no_match', 'below the threshold');
    assert.equal(decide([['a', 0.5], ['b', 0.46]]).kind, 'ambiguous', 'a relative is nearly as close');
    assert.equal(decide([['a', 0.5], ['b', 0.44]]).kind, 'named', 'clear of the margin');
    assert.equal(decide([['a', 0.3]]).kind, 'named', 'a single enrolled person has nobody to be mixed up with');
    assert.equal(decide([['a', 0.2]]).kind, 'no_match');
    assert.equal(decide([]).kind, 'no_match', 'nobody enrolled');
});

test('one name per visit by strict majority; a tie is ambiguous, never a guess', () => {
    const named = (personId, score) => ({ kind: 'named', personId, score });
    assert.deepEqual(decideVisit([named('a', 0.4), named('a', 0.6), named('b', 0.9)]), { named: true, personId: 'a', confidence: 0.5, votes: 2 });
    assert.deepEqual(decideVisit([named('a', 0.4), named('b', 0.9)]), { named: false, reason: 'ambiguous' });
    assert.deepEqual(decideVisit([named('a', 0.4), { kind: 'no_match' }, { kind: 'no_face' }]), { named: true, personId: 'a', confidence: 0.4, votes: 1 });
});

test('with no name the reason is the most telling one the pictures had', () => {
    const reason = kinds => decideVisit(kinds.map(kind => ({ kind }))).reason;
    assert.equal(reason(['night', 'low_quality', 'no_face']), 'night');
    assert.equal(reason(['low_quality', 'no_face']), 'low_quality');
    assert.equal(reason(['no_match', 'night']), 'no_match');
    assert.equal(reason(['ambiguous', 'no_match']), 'ambiguous');
    assert.equal(reason([]), 'no_face');
});
