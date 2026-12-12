// Adding a reference photo from a picture file (the seed import, and anything that wants to enrol a person from a photo). The picture is
// treated exactly like a doorbell picture: find the face, straighten it, embed it; and it must pass the same quality gate as a taught face.

import { EMBEDDING_MODEL } from './faces';
import { colourSpread, cropImage, resizeBilinear } from './image';
import type { PeopleService, ReferenceRefusal } from './service';
import { FACE_CROP_MAX, JPEG_QUALITY, NIGHT_SPREAD, PeopleError, faceCropBox } from './service';
import type { PeopleStore } from './store';
import type { ImageCodec } from './types';

export interface EnrollInput {
    /** Who it is. Created if new (matched ignoring case). */
    name: string;
    image: Uint8Array;
    /** Our camera key, when known. */
    cameraKey?: string | null;
    takenAt?: number;
    /** Stable id of this photo; a photo imported twice with the same key is skipped the second time. */
    key: string;
}

export type EnrollResult =
    | { ok: true; personId: string; referenceId: string }
    | { ok: false; skipped: true; reason: 'already_imported' }
    | { ok: false; skipped: false; reason: ReferenceRefusal | 'no_face' };

export async function enrollPhoto(service: PeopleService, store: PeopleStore, codec: ImageCodec, input: EnrollInput, now = Date.now()): Promise<EnrollResult> {
    const name = input.name.trim();
    if (!name) throw new PeopleError(400, 'a person needs a name');
    const marker = `seed:${input.key}`;
    if (store.db.prepare('SELECT 1 FROM reference_photos WHERE visit_id = ?').get(marker)) return { ok: false, skipped: true, reason: 'already_imported' };
    const settings = store.getSettings();
    const image = await codec.decode(input.image);
    const found = await service.withEngine(async engine => {
        const faces = await engine.detect(image);
        const best = faces.sort((a, b) => (b.box[2] - b.box[0]) * b.score - (a.box[2] - a.box[0]) * a.score)[0];
        return best ? { face: best, ...(await engine.embed(image, best)) } : null;
    });
    if (!found) return { ok: false, skipped: false, reason: 'no_face' };
    const { face, embedding } = found;
    const facePx = face.box[2] - face.box[0];
    const area = cropImage(image, { x: face.box[0], y: face.box[1], w: facePx, h: face.box[3] - face.box[1] }).image;
    if (colourSpread(area) < NIGHT_SPREAD) return { ok: false, skipped: false, reason: 'night' };
    if (face.score < settings.minTeachScore) return { ok: false, skipped: false, reason: 'low_score' };
    if (facePx < settings.minTeachPx) return { ok: false, skipped: false, reason: 'too_small' };

    const cut = cropImage(image, faceCropBox(face)).image;
    const biggest = Math.max(cut.width, cut.height);
    const small = biggest > FACE_CROP_MAX ? resizeBilinear(cut, Math.max(1, Math.round((cut.width * FACE_CROP_MAX) / biggest)), Math.max(1, Math.round((cut.height * FACE_CROP_MAX) / biggest))) : cut;
    const person = store.personByName(name) ?? store.createPerson(name, now);
    const reference = store.addReference({
        personId: person.id, embedding, model: EMBEDDING_MODEL, crop: await codec.encodeJpeg(small, JPEG_QUALITY), cameraKey: input.cameraKey ?? null,
        takenAt: input.takenAt ?? now, confirmed: true, detScore: face.score, facePx, source: 'seed', visitId: marker,
    }, now);
    return { ok: true, personId: person.id, referenceId: reference.id };
}
