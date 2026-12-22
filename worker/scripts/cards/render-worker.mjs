// One render thread of scripts/build-cards.mjs. Each message is one activity: its picture and its cards. The thread
// builds the picture once, draws each card, writes each file (to a temporary name, then renamed, so a stopped build
// never leaves half a file) and answers with each file's size and JPEG quality.
import { renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parentPort } from 'node:worker_threads';
import { photoPicture, renderCard, scenePicture } from './render.mjs';

// The pool already runs one thread per core, so each thread's sharp uses one.
createRequire(import.meta.url)('sharp').concurrency(1);

// The picture's raw pixels. build-cards.mjs has already checked that sharp can read each photo.
async function pictureOf(picture) {
  if (picture.type === 'photo') {
    const { pixels, whole } = await photoPicture(picture.path, picture.kind);
    return { pixels, whole, credit: picture.credit };
  }
  return { pixels: await scenePicture(picture.key), whole: false, credit: '' };
}

parentPort.on('message', async (job) => {
  try {
    const picture = await pictureOf(job.picture);
    const out = [];
    for (const card of job.cards) {
      const { jpeg, quality } = await renderCard(picture.pixels, card.facts, { credit: picture.credit, badgeUnderLabel: picture.whole });
      const temp = `${card.outPath}.tmp`;
      writeFileSync(temp, jpeg);
      renameSync(temp, card.outPath);
      out.push({ bytes: jpeg.length, quality });
    }
    parentPort.postMessage({ ok: true, out });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: `${job.publicId}: ${err.stack ?? err.message}` });
  }
});
