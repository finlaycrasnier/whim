// A scene card with a stock photo in place of the drawing: a CC0 photo that fills the square under the label, with its
// credit bottom right. It is separate from render.mjs because every session card's name carries a hash of that file,
// so a change there draws all of them again.
import { createRequire } from 'node:module';
import { SIZE, TOP, textLayer } from './render.mjs';

const sharp = createRequire(import.meta.url)('sharp');

// The connector sends a scene card with the pick, so the file stays small.
export const SCENE_MAX_BYTES = 200 * 1024;
const QUALITIES = [80, 74, 68, 62, 56, 50, 44, 38, 32, 26, 20];
// The strip at the bottom of a session card's picture that holds the credit.
const STRIP = 44;

// file: the photo. Returns a JPEG Buffer of at most SCENE_MAX_BYTES.
export async function renderScenePhoto(file, credit) {
  // The label, the gradient under it and the credit come from a session card's text layer with no words, so they
  // look the same on both. The credit's strip moves from the foot of that card's picture to the foot of the square.
  const { pixels } = await textLayer({ title: '' }, { credit });
  const row = SIZE * 4;
  const part = (from, height) => ({ input: pixels.subarray(from * row, (from + height) * row), raw: { width: SIZE, height, channels: 4, premultiplied: true }, left: 0 });
  const square = { raw: { width: SIZE, height: SIZE, channels: 3 } };
  const photo = await sharp(file, { failOn: 'none' }).rotate().resize(SIZE, SIZE, { fit: 'cover' }).flatten({ background: '#3b6e8f' }).toColourspace('srgb').removeAlpha().raw().toBuffer();
  const flat = await sharp(photo, square)
    .composite([{ ...part(0, TOP - STRIP), top: 0 }, { ...part(TOP - STRIP, STRIP), top: SIZE - STRIP }])
    .removeAlpha()
    .raw()
    .toBuffer();
  let jpeg;
  for (const quality of QUALITIES) {
    jpeg = await sharp(flat, square).jpeg({ quality, mozjpeg: true }).toBuffer();
    if (jpeg.length <= SCENE_MAX_BYTES) return jpeg;
  }
  throw new Error(`${file}: no JPEG quality gives a scene card under ${SCENE_MAX_BYTES} bytes`);
}
