// Where to cut an image so that it fills a card's picture. The faces, the lines of text and the part that draws the eye
// come from scripts/photo-focus.swift. Boxes are [left, top, right, bottom] in parts of the image. No imports.

const NONE = { faces: [], text: [], eye: [] };
const STEPS = 60;
// Text at least this tall, as a part of the picture's height, is a headline. A cut through smaller print counts for less.
const HEADLINE = 0.09;
const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const area = (b) => Math.max(1e-6, (b[2] - b[0]) * (b[3] - b[1]));

// The part of the image to show in a picture of the given shape (width over height): the cut that keeps the most of its
// faces and slices the fewest words. label is the part of the picture that the card's label covers.
// Returns { left, top, width, height } in parts of the image.
export function cropWindow({ width, height, kind, focus, shape, label }) {
  const { faces, text, eye } = { ...NONE, ...focus };
  const own = width / height;
  const w = Math.min(1, shape / own);
  const h = Math.min(1, own / shape);
  const centre = eye.length ? [(eye[0][0] + eye[0][2]) / 2, (eye[0][1] + eye[0][3]) / 2] : [0.5, faces.length ? 0.4 : 0.42];
  let best = null;
  for (let i = 0; i <= STEPS; i++) {
    const left = ((1 - w) * i) / STEPS;
    const top = ((1 - h) * i) / STEPS;
    const shown = [left, top, left + w, top + h];
    const covered = [left + label[0] * w, top + label[1] * h, left + label[2] * w, top + label[3] * h];
    let cost = Math.abs(left + w / 2 - centre[0]) + Math.abs(top + h / 2 - centre[1]);
    for (const f of faces) {
      const seen = overlap(f, shown) / area(f);
      const size = Math.sqrt(area(f));
      cost += (1 - seen) * (2 + 20 * size) + (overlap(f, covered) / area(f)) * (1 + 10 * size);
    }
    for (const t of text) {
      const seen = overlap(t, shown) / area(t);
      const tall = (t[3] - t[1]) / h;
      const weight = kind === 'flyer' ? 12 : 3;
      if (seen > 0.04 && seen < 0.96) cost += weight * tall * 4 * Math.min(1, tall / HEADLINE);
      cost += (overlap(t, covered) / area(t)) * weight * tall;
    }
    if (best === null || cost < best.cost - 1e-9) best = { cost, left, top };
  }
  return { left: best.left, top: best.top, width: w, height: h };
}
