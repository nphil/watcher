import assert from 'node:assert/strict';
import test from 'node:test';

import { ARCFACE_TEMPLATE, alignFace, decodeScrfd, estimateAlignment, mapLandmarks, normalise } from '../src/people/faces.ts';
import { colourSpread, cropImage, invertAffine, applyAffine, newImage, resizeBilinear, warpAffine } from '../src/people/image.ts';

const close = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message ?? ''} ${a} vs ${b}`);

// Landmarks of a face in a 300 x 300 picture and the matrix OpenCV 5.1 (cv2.estimateAffinePartial2D, the least-squares similarity InsightFace uses)
// gives for them (single-precision, so the match is to about 1e-5). Produced once with the Python reference; the numbers are not an echo of this code.
const LANDMARKS = [120.3, 100.2, 190.1, 98.7, 155.5, 150.9, 130.0, 190.2, 185.4, 189.0];
const EXPECTED = [0.4700308911070532, -0.009401989084232945, -16.050060403512134, 0.009401989084232945, 0.4700308911070532, 1.9011194601737458];
const SHIFTED = LANDMARKS.map((value, i) => (i % 2 === 0 ? value - 100 : value));
const EXPECTED_SHIFTED = [0.47003090366537764, -0.00940198845999452, 30.95303328872457, 0.00940198845999452, 0.47003090366537764, 2.841316680310186];

test('the alignment matrix is the same one the Python reference computes', () => {
    estimateAlignment(LANDMARKS).forEach((value, i) => close(value, EXPECTED[i], 1e-4, `entry ${i}`));
    estimateAlignment(SHIFTED).forEach((value, i) => close(value, EXPECTED_SHIFTED[i], 1e-4, `shifted entry ${i}`));
});

test('after alignment the five landmarks land on the ArcFace template, whatever the face size or tilt', () => {
    const turn = (angle, scale, dx, dy) => ARCFACE_TEMPLATE.map((value, i, all) => {
        const x = all[i - (i % 2)];
        const y = all[i - (i % 2) + 1];
        const rx = (x * Math.cos(angle) - y * Math.sin(angle)) * scale + dx;
        const ry = (x * Math.sin(angle) + y * Math.cos(angle)) * scale + dy;
        return i % 2 === 0 ? rx : ry;
    });
    for (const [angle, scale] of [[0, 1], [0.3, 2.5], [-0.5, 0.8]]) {
        const landmarks = turn(angle, scale, 150, 90);
        const landed = mapLandmarks(landmarks, estimateAlignment(landmarks));
        landed.forEach((value, i) => close(value, ARCFACE_TEMPLATE[i], 1e-9, `angle ${angle} point ${i}`));
    }
    assert.throws(() => estimateAlignment([5, 5, 5, 5, 5, 5, 5, 5, 5, 5]), /one place/);
});

test('warpAffine moves pixels the way the matrix says and leaves the outside black', () => {
    const src = newImage(8, 8);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) src.data.set([x * 30, y * 30, 7], (y * 8 + x) * 3);
    const shifted = warpAffine(src, [1, 0, 2, 0, 1, 1], 8, 8);
    assert.deepEqual([...shifted.data.slice((1 * 8 + 2) * 3, (1 * 8 + 2) * 3 + 3)], [0, 0, 7], 'source (0,0) lands on (2,1)');
    assert.deepEqual([...shifted.data.slice(0, 3)], [0, 0, 0], 'nothing came from outside the picture');
    const doubled = warpAffine(src, [2, 0, 0, 0, 2, 0], 4, 4);
    assert.deepEqual([...doubled.data.slice((1 * 4 + 1) * 3, (1 * 4 + 1) * 3 + 3)], [15, 15, 7], 'a half-way sample between source pixels (0..1) is their average');
    const [x, y] = applyAffine(invertAffine([0.5, 0, 3, 0, 0.5, 4]), 5, 6);
    close(x, 4, 1e-9);
    close(y, 4, 1e-9);
});

test('alignFace cuts a 112 x 112 picture centred on the face', () => {
    const src = newImage(300, 300);
    for (let y = 0; y < 300; y++) for (let x = 0; x < 300; x++) src.data.set([x % 256, y % 256, 0], (y * 300 + x) * 3);
    const landmarks = ARCFACE_TEMPLATE.map(value => value * 2 + 40);
    const aligned = alignFace(src, landmarks);
    assert.equal(aligned.width, 112);
    assert.equal(aligned.height, 112);
    // Output (56, 56) comes from source (56 * 2 + 40, 56 * 2 + 40) = (152, 152).
    assert.deepEqual([...aligned.data.slice((56 * 112 + 56) * 3, (56 * 112 + 56) * 3 + 2)], [152, 152]);
});

test('resize matches OpenCV INTER_LINEAR: half-pixel centres, edges repeated', () => {
    const ramp = newImage(4, 1);
    [0, 10, 20, 30].forEach((value, x) => ramp.data.set([value, value, value], x * 3));
    const half = resizeBilinear(ramp, 2, 1);
    assert.deepEqual([half.data[0], half.data[3]], [5, 25]);
    const wide = resizeBilinear(ramp, 8, 1);
    assert.deepEqual([...wide.data].filter((_, i) => i % 3 === 0), [0, 3, 8, 13, 18, 23, 28, 30]);
    const same = resizeBilinear(ramp, 4, 1);
    assert.deepEqual([...same.data], [...ramp.data]);
});

test('cropImage clamps to the picture and says where the cut-out began', () => {
    const src = newImage(10, 10);
    src.data.fill(9);
    const cut = cropImage(src, { x: -5, y: 6, w: 8, h: 20 });
    assert.deepEqual([cut.x, cut.y, cut.image.width, cut.image.height], [0, 6, 3, 4]);
    assert.equal(cropImage(src, { x: 20, y: 20, w: 5, h: 5 }).image.width, 0);
});

test('colour spread is 0 for a grey (night-vision) picture and large for a coloured one', () => {
    const grey = newImage(4, 4);
    grey.data.fill(120);
    assert.equal(colourSpread(grey), 0);
    const coloured = newImage(4, 4);
    for (let i = 0; i < coloured.data.length; i += 3) coloured.data.set([200, 100, 50], i);
    assert.equal(colourSpread(coloured), 150);
    assert.equal(colourSpread(newImage(0, 0)), 0);
});

test('SCRFD output decoding: scores, boxes and landmarks at the right place, overlapping duplicates removed', () => {
    const outputs = [12800, 3200, 800].map(size => new Float32Array(size)).concat([12800, 3200, 800].map(size => new Float32Array(size * 4)), [12800, 3200, 800].map(size => new Float32Array(size * 10)));
    // Stride 8, cell column 10, row 20 -> centre (80, 160); two anchors in the cell fire, the second a little weaker.
    const cell = 20 * 80 + 10;
    for (const [anchor, score] of [[0, 0.9], [1, 0.7]]) {
        const i = cell * 2 + anchor;
        outputs[0][i] = score;
        outputs[3].set([2, 2, 2, 2], i * 4); // 2 strides in each direction: a 32 px box
        outputs[6].set([-1, -1, 1, -1, 0, 0, -1, 1, 1, 1], i * 10);
    }
    // A weak cell elsewhere is under the threshold.
    outputs[1][5] = 0.3;
    const { boxes, kps, count } = decodeScrfd(outputs, 0.5);
    assert.equal(count, 1);
    assert.deepEqual([...boxes.slice(0, 4)], [64, 144, 96, 176]);
    close(boxes[4], 0.9, 1e-6);
    assert.deepEqual([...kps], [72, 152, 88, 152, 80, 160, 72, 168, 88, 168]);
});

test('normalise gives unit length and leaves a zero vector alone', () => {
    const v = normalise([3, 4]);
    close(v[0], 0.6, 1e-6);
    close(v[1], 0.8, 1e-6);
    assert.deepEqual([...normalise([0, 0])], [0, 0]);
});
