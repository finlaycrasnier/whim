// whim-collector: the automatic event collector (planning/collector-plan.md). It has no public address: two daily
// timers write job rows and queue messages, and the queue consumer runs one job per message. It shares the D1
// database and Workers AI with the connector (worker/), and writes cards to the CARDS key-value store that the
// connector reads.
import font500 from './fonts/m-plus-rounded-1c-latin-500-normal.woff2';
import font800 from './fonts/m-plus-rounded-1c-latin-800-normal.woff2';
import { Db } from './db.js';
import { Usage } from './usage.js';
import { handleBatch } from './consumer.js';
import { runTimer } from './timer.js';
import { base64 } from './cards.js';
import { EmailMessage } from 'cloudflare:email';
import { mailer } from './alerts.js';

let fonts = null;
const cardFonts = () => (fonts ??= { w500: base64(new Uint8Array(font500)), w800: base64(new Uint8Array(font800)) });

function deps(env) {
  return {
    d1: env.DB,
    queue: env.QUEUE,
    ai: env.AI,
    cards: env.CARDS,
    log: env.LOG,
    // The alert email: null unless the ALERT binding, the ALERT_TO secret and ALERT_FROM are set (alerts.js).
    mail: mailer(env, EmailMessage),
    launch: async () => (await import('@cloudflare/puppeteer')).default.launch(env.BROWSER),
    // A function, so the fonts are encoded only for a card job, once per isolate.
    fonts: cardFonts,
    fetchFn: (...args) => fetch(...args),
    nowMs: Date.now(),
    // A page job may wait a few seconds for a busy site (fetch-routine.js waitForSite). A timer uses no CPU time.
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    clock: () => Date.now(),
  };
}

export default {
  async scheduled(controller, env) {
    const base = deps(env);
    const db = new Db(env.DB);
    const nowMs = controller.scheduledTime ?? Date.now();
    const usage = await Usage.load(db, nowMs);
    const out = await runTimer({ ...base, db, usage, nowMs }, controller.cron);
    console.log('collector timer', controller.cron, JSON.stringify(out));
  },

  async queue(batch, env) {
    await handleBatch(batch, () => deps(env));
  },
};
