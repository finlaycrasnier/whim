// A model job: one staged record from a source that passed its run check becomes a live activity, or is merged,
// skipped or held. The plain-code steps run first, so a record that merges or is skipped costs no neurons. The
// record goes live in one D1 batch: the activity, its sessions, its vector, its card row and the links back.
import { baselineFor, findMerge, homeArea, locate, sentimentFor, slug } from './facts.js';
import { AREA_LIST, areaAt } from './areas.js';
import { SOURCE_BY_ID, rankOf } from './sources.js';
import { keepOrSkip, kindByRule, KIND_WORDS } from './kind.js';
import { NEURONS_PER_EVENT, NEURONS_PER_LINE, PROMPT_VERSION, activityText, belowFloorOnly, checkTexts, contacts, embed, fixTexts, textProblems, vectorHex, writeTexts } from './model.js';
import { ServiceFault, failTry, finishJob, sendLater } from './jobs.js';
import { sceneOf } from './cards.js';
import { PHOTOS } from './place-photos.js';
import { lineTexts, onlyTitle, withSourcePrice } from './source-line.js';
import { sourceFact, sourceFacts, statusFromSessions } from './repeats.js';
import { localDate, publicIdFor, sha256Hex, utcText } from './util.js';

// The reason of a record whose map point is in none of the areas. The status line counts these.
export const OUTSIDE_AREA = 'outside every area';
// The reason of a record that reached its model job with no session left to attend.
export const NO_FUTURE_SESSION = 'no future session';
// The reason of a record whose checked description still leaves a stranger guessing. The status line counts these.
export const UNCLEAR = 'the source does not say what it is';

// The embedding versions the collector can make: the model, the size and the prompt version of the texts.
export function parseVersion(version) {
  const m = /^qwen3-embedding-0\.6b(?:-d(\d+))?\/texts-(v\d+)$/.exec(version ?? '');
  if (!m) return null;
  return { dims: m[1] ? Number(m[1]) : 1024, prompt: m[2] };
}

// The texts that go live, with the read_by mark, and whether they are clear (checkTexts), or null when none may.
// checked: the check model's answers, the latest first. unchecked: the written texts may go live when no checked text
// keeps the rules. A text a little short goes live at its floor, and a checked one comes before any unchecked one,
// because the second model has read it against the source. Written texts take the verdict of the latest check answer, and with no answer they count as clear.
function liveTexts(written, checked, { unchecked }) {
  const as = (texts, readBy, clear) => ({ texts: { ...texts, readBy }, clear });
  const full = checked.find((a) => textProblems(a.texts).length === 0);
  if (full) return as(full.texts, 'checked', full.clear);
  const short = checked.find((a) => textProblems(a.texts, { floor: true }).length === 0);
  if (short) return as(short.texts, 'checked-short', short.clear);
  if (!unchecked) return null;
  const clear = checked[0]?.clear ?? true;
  if (textProblems(written).length === 0) return as(written, 'written', clear);
  if (textProblems(written, { floor: true }).length === 0) return as(written, 'written-short', clear);
  return null;
}

async function setStaging(db, id, state, reason, nowMs, extra = {}) {
  await db.run(
    `UPDATE collector_staging SET state = ?2, reason = ?3, updated_at = ?4, texts = coalesce(?5, texts), activity_id = coalesce(?6, activity_id) WHERE id = ?1`,
    id, state, reason, utcText(nowMs), extra.texts ? JSON.stringify(extra.texts) : null, extra.activityId ?? null,
  );
}

// The sessions that can still be attended, by the rule of the queue (repeats.js). A day session counts until its day
// ends where the source is.
const futureSessions = (record, nowMs, zone) =>
  record.sessions.filter((s) => (s.start ? Date.parse(s.end ?? s.start) > nowMs : s.day >= localDate(nowMs, zone)) && !['cancelled', 'sold_out', 'postponed'].includes(s.status));

export async function modelJob(deps, job) {
  const { db, nowMs, usage } = deps;
  const row = await db.first(`SELECT id, source_id, item_key, record, state, activity_id FROM collector_staging WHERE id = ?1`, Number(job.target));
  if (!row || row.state !== 'ready') {
    await finishJob(db, job, 'skipped', row ? `staging row is ${row.state}` : 'no staging row', nowMs);
    return { outcome: 'skipped' };
  }
  const record = withSourcePrice(JSON.parse(row.record));
  const home = homeArea(record);

  // 1. A record of a stored activity: it stays ready, and the next timer's set update applies it (applyUpdates).
  if (row.activity_id) {
    await finishJob(db, job, 'done', 'update', nowMs);
    return { outcome: 'update' };
  }
  // 2. Needed facts and keep-or-skip by rule.
  if (futureSessions(record, nowMs, home.timeZone).length === 0) return endAs(deps, job, row, 'skipped', NO_FUTURE_SESSION);
  if (!record.place.name && !record.place.address) return endAs(deps, job, row, 'held', 'no place');
  const titleProblems = contacts(record.title);
  if (titleProblems.length) return endAs(deps, job, row, 'skipped', `the title ${titleProblems.join(', ')}`);
  const rule = keepOrSkip(record);
  if (rule.decision === 'skip') return endAs(deps, job, row, 'skipped', rule.why);

  // 3. Merge with a stored activity: the stored record stays the kept copy and takes the new record's empty facts.
  // When the stored activity came from a source the collector trusts less (an open listing site), and this record
  // comes from the venue's own site, this record takes it over instead (see SOURCE_RANK).
  const joinTwin = async (twin) => {
    const owner = await db.first(`SELECT source_id, item_key FROM collector_items WHERE activity_id = ?1 AND owner = 1`, twin.id);
    if (owner && rankOf(row.source_id) > rankOf(owner.source_id)) {
      await takeOver(deps, row, record, twin.id, owner);
      await finishJob(db, job, 'done', `took over activity ${twin.id} from ${owner.source_id}`, nowMs);
      return { outcome: 'took_over', activityId: twin.id };
    }
    await mergeInto(deps, row, record, twin.id, owner);
    await finishJob(db, job, 'done', `merged into activity ${twin.id}`, nowMs);
    return { outcome: 'merged', activityId: twin.id };
  };
  const twin = await findMerge(db, record);
  if (twin) return joinTwin(twin);

  // 4. Location.
  const where = await locate(deps, record);
  // The place search waits (another job reads it, or it asked for a rest): one delayed send to its next free slot.
  if (where.later) return { outcome: await sendLater(deps, job, where.later, { site: where.site }) };
  if (where.missing) return endAs(deps, job, row, 'held', 'no map location');
  // A twin in another area is matched by map point only, so a record that had none is looked at again with the
  // point it was given.
  if (!Number.isFinite(record.place.lat) || !Number.isFinite(record.place.lon)) {
    const located = await findMerge(db, { ...record, place: where.place });
    if (located && located.city !== home.key) return joinTwin(located);
  }
  // The record goes live in the area its map point is in, which may be another of our areas than its source's (a
  // London listing's event in Harrow goes live under Watford). A point in none is skipped.
  const area = areaAt(where.place);
  if (!area) return endAs(deps, job, row, 'skipped', OUTSIDE_AREA);

  // 5. The active embedding version must be one the collector makes with its own prompt version.
  const settings = await db.first('SELECT active_embedding_version FROM settings WHERE id = 1');
  const version = settings?.active_embedding_version ?? null;
  const made = parseVersion(version);
  if (!made || made.prompt !== PROMPT_VERSION) {
    return endAs(deps, job, row, 'held', `the active embedding version ${version} is not one the collector makes`);
  }

  // 6. The texts, within the neuron cap. A record with only a title takes its source's own sentence and the texts written
  // by hand for it (source-line.js), so no model writes or checks it. A title alone from an open listing site, with no
  // such sentence, is held: the models invent what it is, and the check passes the invention. The models write the texts
  // of every other record.
  let texts = lineTexts(record);
  if (!texts && rankOf(record.source) === 0 && onlyTitle(record)) return endAs(deps, job, row, 'held', UNCLEAR);
  if (texts) record.sourceText = `${record.title}. ${texts.description}`;
  if (!usage.has('neurons', texts ? NEURONS_PER_LINE : NEURONS_PER_EVENT)) {
    await db.run(`UPDATE collector_jobs SET state = 'waiting' WHERE id = ?1`, job.id);
    return { outcome: 'cap' };
  }
  let kind = kindByRule(record);
  const seen = { ...record, place: { ...where.place, address: where.place.address === area.name ? null : where.place.address } };
  let neurons = 0;
  if (texts === null) {
    try {
      let wrote = await writeTexts(deps, seen, { decide: kind === null, area: area.words });
      neurons += wrote.neurons;
      if (wrote.error) throw new Error(wrote.error);
      if (kind === null) {
        if (!wrote.keep) return endAs(deps, job, row, 'skipped', `model: ${wrote.why ?? 'not an activity'}`);
        kind = wrote.kind;
        if (!kind) return endAs(deps, job, row, 'held', 'the model gave no kind');
      }
      let problems = textProblems(wrote.texts);
      if (problems.length) {
        // The fix pass: the model sees its own answer and the word count of each short part, and sends back only the
        // parts it changes. It runs once, and only when the first answer broke a rule.
        const fixed = await fixTexts(deps, seen, wrote, { area: area.words });
        neurons += fixed.neurons;
        wrote = { ...wrote, texts: fixed.texts, parts: fixed.parts };
        problems = textProblems(wrote.texts);
      }
      texts = wrote.texts;
      // The check model reads every record, and is also told what the written texts still break.
      const checked = await checkTexts(deps, { ...seen, kind }, texts, problems);
      neurons += checked.neurons;
      const answers = checked.error ? [] : [checked];
      const broken = answers.length ? textProblems(checked.texts) : [];
      let fault = null;
      if (broken.length) {
        // One more check, on the checked texts, with what they break. Its failure leaves the first answer in place.
        try {
          const again = await checkTexts(deps, { ...seen, kind }, checked.texts, broken);
          neurons += again.neurons;
          if (!again.error) answers.unshift(again);
        } catch (err) {
          fault = err;
        }
      }
      // An open listing site's texts (rank 0) never go live unchecked.
      const live = liveTexts(texts, answers, { unchecked: rankOf(record.source) >= 1 });
      if (live) {
        // The description still does not say what it is: the source does not say, and another try would not either.
        if (!live.clear) return { ...(await endAs(deps, job, row, 'held', UNCLEAR)), neurons };
        texts = live.texts;
      }
      // The second check could not run: the job waits for the service, and uses up no try.
      else if (fault instanceof ServiceFault) throw fault;
      // Far too short and nothing else wrong: another try would write the same short texts, so the record is held.
      else if ([texts, ...answers.map((a) => a.texts)].every(belowFloorOnly)) {
        return { ...(await endAs(deps, job, row, 'held', `texts too short after the fix pass: ${textProblems(texts, { floor: true }).join('; ')}`.slice(0, 280))), neurons };
      } else throw new Error(`texts break the rules: ${textProblems(answers[0]?.texts ?? texts).slice(0, 3).join('; ')}`);
    } catch (err) {
      const how = await failTry(deps, job, err);
      return { outcome: how, neurons };
    }
  }

  // 7. The vector.
  const text = activityText(record.title, record.genre, texts);
  let vector;
  try {
    const got = await embed(deps, text, made.dims);
    neurons += got.neurons;
    vector = got.vector;
  } catch (err) {
    const how = await failTry(deps, job, err);
    return { outcome: how, neurons };
  }

  // 8. Sentiment, then live.
  const actId = record.act ? `act:${slug(record.act)}` : null;
  const organiserId = record.organiser ? `org:${slug(record.organiser)}` : null;
  const sentiment = await sentimentFor(db, { actId, organiserId, placeName: record.place.name, city: area.key });
  const publicId = await publicIdFor(record.source, record.key, area.idPrefix);
  await goLive(deps, { row, record, kind, texts, text, vector, version, place: where.place, area, sentiment, actId, organiserId, publicId });
  await finishJob(db, job, 'done', `live as ${publicId}, ${neurons.toFixed(1)} neurons`, nowMs);
  return { outcome: 'live', publicId, neurons };
}

async function endAs(deps, job, row, state, why) {
  await setStaging(deps.db, row.id, state, why, deps.nowMs);
  await finishJob(deps.db, job, 'done', `${state}: ${why}`, deps.nowMs);
  return { outcome: state, why };
}

// The status of an activity from its sessions: cancelled when every coming session is cancelled.
function activityStatus(record) {
  const statuses = record.sessions.map((s) => s.status);
  if (statuses.length && statuses.every((s) => s === 'cancelled')) return 'cancelled';
  if (statuses.length && statuses.every((s) => s === 'sold_out')) return 'sold_out';
  return 'live';
}

const sessionRows = (record, nowMs, zone = homeArea(record).timeZone) =>
  JSON.stringify(record.sessions.map((s) => ({
    starts_at: s.start ?? null,
    start_on: s.start ? null : s.day,
    ends_at: s.start ? s.end ?? null : null,
    status: ['live', 'sold_out', 'cancelled', 'postponed', 'rescheduled'].includes(s.status) ? s.status : 'live',
    is_past: (s.start ? Date.parse(s.end ?? s.start) < nowMs : s.day < localDate(nowMs, zone)) ? 1 : 0,
  })));

const SESSIONS_SQL = `INSERT INTO sessions (activity_id, starts_at, start_on, ends_at, status, is_past)
  SELECT (SELECT id FROM activities WHERE public_id = ?1), json_extract(value, '$.starts_at'), json_extract(value, '$.start_on'),
    json_extract(value, '$.ends_at'), json_extract(value, '$.status'), json_extract(value, '$.is_past')
  FROM json_each(?2) WHERE true
  ON CONFLICT DO NOTHING`;

// True when a stored session of the activity starts within 15 minutes of the start: the same date written again by
// another site.
const NEAR_STORED = (activity, start) => `EXISTS (SELECT 1 FROM sessions x WHERE x.activity_id = ${activity} AND x.starts_at IS NOT NULL
  AND abs(julianday(x.starts_at) - julianday(${start})) * 1440 <= 15)`;
const STORED_SESSIONS_SQL = SESSIONS_SQL.replace('(SELECT id FROM activities WHERE public_id = ?1)', '?1');

// area: the area the record goes live in (its activities.city, currency, normal reach and price, and local date).
export async function goLive(deps, { row, record, kind, texts, text, vector, version, place, area, sentiment, actId, organiserId, publicId }) {
  const { db, nowMs } = deps;
  const today = localDate(nowMs, area.timeZone);
  const base = baselineFor(area.key, kind);
  const timed = record.sessions.some((s) => s.start);
  const sourceFingerprint = await sha256Hex(record.sourceText ?? '');
  const scene = sceneOf({ kind: KIND_WORDS[kind], title: record.title, genre: record.genre, place_name: place.name, description: texts.description });
  // The activity keeps only the event's own photo; its card may take one of the venue or a stock one (cards.js).
  const cardPhoto = record.photo ?? (deps.photos ?? PHOTOS).fallbackPhoto({ city: area.key, place: place.name, scene, seed: publicId });
  const now = utcText(nowMs);
  await db.batch([
    [
      `INSERT INTO activities (public_id, city, title, description, photo, link, place_name, address, latitude, longitude, venue_id,
         organiser_id, act_id, kind, genre, status, fixed_start, currency, price_amount, price_text, min_age,
         normal_reach_minutes, normal_price_amount, last_checked_on, sentiment_mark, sentiment_reason, sentiment_on, sentiment_pages,
         evidence, source_text, source_text_info)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, '[]', ?28, ?29, ?30)
       ON CONFLICT (public_id) DO NOTHING`,
      publicId, area.key, record.title, texts.description, record.photo, record.link, place.name, place.address === area.name ? null : place.address,
      place.lat, place.lon, place.venueId ?? null, organiserId, actId, kind, record.genre, activityStatus(record), timed ? 1 : 0, area.currency,
      record.price ? record.price.cents : null, record.price ? record.price.text : null, record.minAge, base.reach, base.price, today,
      sentiment.mark, sentiment.reason, today, JSON.stringify(record.evidence), record.sourceText,
      JSON.stringify({ url: record.link, fetched: record.fetchedOn, source: record.source }),
    ],
    [SESSIONS_SQL, publicId, sessionRows(record, nowMs)],
    [
      `INSERT INTO activity_vectors (activity_id, embedding_version, activity_text, vector, source_text_fingerprint, read_by)
       SELECT id, ?2, ?3, unhex(?4), ?5, ?6 FROM activities WHERE public_id = ?1
       ON CONFLICT (activity_id, embedding_version) DO NOTHING`,
      publicId, version, text, vectorHex(vector), sourceFingerprint, `collector:${texts.readBy}`,
    ],
    [
      `INSERT INTO collector_cards (activity_id, scene, photo, updated_at) SELECT id, ?2, ?3, ?4 FROM activities WHERE public_id = ?1
       ON CONFLICT (activity_id) DO NOTHING`,
      publicId, scene, cardPhoto, now,
    ],
    // The item that created the activity owns it.
    [`UPDATE collector_items SET activity_id = (SELECT id FROM activities WHERE public_id = ?3), owner = 1 WHERE source_id = ?1 AND item_key = ?2`, row.source_id, row.item_key, publicId],
    [
      `UPDATE collector_staging SET state = 'live', reason = NULL, updated_at = ?2, texts = ?3, activity_id = (SELECT id FROM activities WHERE public_id = ?4) WHERE id = ?1`,
      row.id, now, JSON.stringify(texts), publicId,
    ],
  ]);
}

// Sets the status of an activity's sessions from a record that lists the same starts or days (?1 the activity, ?2
// sessionRows).
const SESSION_STATUS_SQL = `UPDATE sessions SET status = json_extract(j.value, '$.status')
  FROM json_each(?2) j
  WHERE sessions.activity_id = ?1 AND sessions.starts_at IS json_extract(j.value, '$.starts_at')
    AND sessions.start_on IS json_extract(j.value, '$.start_on')
    AND coalesce(sessions.status, 'live') <> json_extract(j.value, '$.status')`;

// Merges a record into a stored activity: the stored values stay, and only its empty facts are filled. The new
// record's sessions are added (a session that exists is kept), except that an item of an open listing site (rank 0)
// adds none, and an item that may not set statuses (mayState) adds no start within 15 minutes of a stored one, so a
// copy's 19:45 cannot keep an activity live when the venue cancels its 20:00. The item does not own the activity (owner 0), so its
// later reads can never change the activity's price, or hold it back. owner: the activity's owning item, or null for
// a hand-made one. The record sets the status of the sessions it lists only when mayState says so.
// When the record brings the activity's first photo of its own, the card takes it in place of a venue or stock photo and
// is drawn again.
async function mergeInto(deps, row, record, activityId, owner) {
  const { db, nowMs, cards, usage } = deps;
  const now = utcText(nowMs);
  const hasPoint = Number.isFinite(record.place.lat) && Number.isFinite(record.place.lon);
  const states = mayState(row.source_id, owner);
  const addSessions = rankOf(row.source_id) === 0 ? []
    : [[states ? STORED_SESSIONS_SQL : STORED_SESSIONS_SQL.replace('WHERE true', `WHERE NOT ${NEAR_STORED('?1', "json_extract(value, '$.starts_at')")}`), activityId, sessionRows(record, nowMs)]];
  // Read and written before the activity's own update, while its photo is still empty.
  const noPhoto = `activity_id = ?1 AND EXISTS (SELECT 1 FROM activities a WHERE a.id = ?1 AND a.photo IS NULL)`;
  const firstPhoto = record.photo ? [
    [`SELECT kv_key FROM collector_cards WHERE ${noPhoto} AND kv_key IS NOT NULL`, activityId],
    [`UPDATE collector_cards SET photo = ?2, kv_key = NULL, bytes = NULL, updated_at = ?3 WHERE ${noPhoto}`, activityId, record.photo, now],
  ] : [];
  const results = await db.batch([
    ...firstPhoto,
    [
      `UPDATE activities SET price_amount = coalesce(price_amount, ?2), price_text = coalesce(price_text, ?3), min_age = coalesce(min_age, ?4),
         photo = coalesce(photo, ?5), genre = coalesce(genre, ?6),
         latitude = CASE WHEN latitude IS NULL AND ?7 THEN ?8 ELSE latitude END,
         longitude = CASE WHEN longitude IS NULL AND ?7 THEN ?9 ELSE longitude END
       WHERE id = ?1`,
      activityId, record.price ? record.price.cents : null, record.price ? record.price.text : null, record.minAge, record.photo, record.genre,
      hasPoint ? 1 : 0, hasPoint ? record.place.lat : null, hasPoint ? record.place.lon : null,
    ],
    ...addSessions,
    ...(states ? [
      [SESSION_STATUS_SQL, activityId, sessionRows(record, nowMs)],
      [statusFromSessions('?1', '?2'), activityId, now],
    ] : []),
    [`UPDATE collector_items SET activity_id = ?3, owner = 0 WHERE source_id = ?1 AND item_key = ?2`, row.source_id, row.item_key, activityId],
    [`UPDATE collector_staging SET state = 'merged', reason = ?3, updated_at = ?2, activity_id = ?4 WHERE id = ?1`, row.id, now, `same as activity ${activityId}`, activityId],
  ]);
  if (firstPhoto.length) await dropCard({ cards, usage }, results[0][0]?.kv_key);
}

// Deletes a drawn card that its row no longer names.
async function dropCard({ cards, usage }, key) {
  if (!key || !cards || !usage.has('kv_deletes', 1)) return;
  await cards.delete(key);
  usage.add('kv_deletes', 1);
}

// True when a merged item of a source may set the status of the sessions its own record lists:
// - the activity has no owning item (a hand-made one) and the source has rank 1 or more, so a cancelled or sold-out
//   date on the venue's own page counts;
// - the activity's owner is an item of the same recurring source: another date of the same event.
// On an open listing site (rank 0) anyone can post a near-copy, so its merged items never do.
const mayState = (sourceId, owner) => (owner ? SOURCE_BY_ID.get(sourceId)?.recurring === true && owner.source_id === sourceId : rankOf(sourceId) >= 1);

// A record from a better-ranked source takes over an activity a lower-ranked source created: its link and facts
// (status, price, minimum age, photo, evidence, session statuses) replace the copy's, its sessions are added, and its
// item becomes the owner. The texts stay. The copy's drawn card is dropped, so the card is drawn again from this
// record's photo, or from the photo the card row had when this record has none.
async function takeOver(deps, row, record, activityId, owner) {
  const { db, nowMs, cards, usage } = deps;
  const now = utcText(nowMs);
  const card = await db.first(`SELECT kv_key FROM collector_cards WHERE activity_id = ?1`, activityId);
  await db.batch([
    [
      `UPDATE activities SET link = ?2, status = ?3, price_amount = ?4, price_text = ?5, min_age = ?6, photo = coalesce(?7, photo),
         evidence = ?8, source_text_info = ?9, last_checked_on = ?10
       WHERE id = ?1`,
      activityId, record.link, activityStatus(record), record.price ? record.price.cents : null, record.price ? record.price.text : null,
      record.minAge, record.photo, JSON.stringify(record.evidence), JSON.stringify({ url: record.link, fetched: record.fetchedOn, source: record.source }),
      localDate(nowMs, homeArea(record).timeZone),
    ],
    [STORED_SESSIONS_SQL, activityId, sessionRows(record, nowMs)],
    [SESSION_STATUS_SQL, activityId, sessionRows(record, nowMs)],
    // Dates that other items added count too.
    [statusFromSessions('?1', '?2'), activityId, now],
    // The old owner first, so the one-owner index holds at every step.
    [`UPDATE collector_items SET owner = 0 WHERE source_id = ?1 AND item_key = ?2`, owner.source_id, owner.item_key],
    [`UPDATE collector_items SET activity_id = ?3, owner = 1 WHERE source_id = ?1 AND item_key = ?2`, row.source_id, row.item_key, activityId],
    [`UPDATE collector_cards SET photo = coalesce(?2, photo), kv_key = NULL, bytes = NULL, updated_at = ?3 WHERE activity_id = ?1`, activityId, record.photo, now],
    [`UPDATE collector_staging SET state = 'merged', reason = ?3, updated_at = ?2, activity_id = ?4 WHERE id = ?1`,
      row.id, now, `took over activity ${activityId} from ${owner.source_id}`, activityId],
  ]);
  await dropCard({ cards, usage }, card?.kv_key);
}

// Applies the ready records of stored activities as set updates in D1: changed records, and records that joinRepeats
// (repeats.js) marked as another date of a stored activity, whose items are linked here as non-owners, first, so they
// count in the steps below. New sessions are added as mergeInto adds them: an item that does not own the activity adds
// none from an open listing site, and no start within 15 minutes of a stored one when it may not set statuses. Which
// item may change what is there already:
// - The item that owns the activity (collector_items.owner = 1) sets its session statuses, price and checked date. When
//   it is the only linked item, its record is the whole programme: a coming session it no longer lists is cancelled
//   (the event moved), and the link, place name and address follow the record, and so does the title, except on an
//   open listing site or when the title holds a web address, an email address or a phone number. A changed title or
//   place clears the drawn card, so it is drawn again. A new place with no map point of its own takes the point of a
//   stored venue of that name, else none, so the activity is left out of matching until it has one. A record with 60
//   sessions may have been cut (extract.js), so it cancels nothing.
// - An item merged into another record fills an empty price. It sets the status of the sessions its own record lists
//   only when mayState (above) allows it: a source of rank 1 or more on a hand-made activity, or another date of the
//   owner's own recurring source. So a copy of an event that someone posts on a listing site can never mark the real
//   record sold out, cancelled or free.
// The activity's status then follows all its coming sessions (statusFromSessions). The texts stay. OR IGNORE: a value
// the table refuses (a session that ends before it starts) is left out, and the other records still apply. The number
// of statements is APPLY_QUERIES whatever the number of records, so the Worker's CPU does no per-record work. Runs
// before each model slice. Returns the number of records applied.
export const APPLY_QUERIES = 10;
export async function applyUpdates(deps) {
  const { db, nowMs, cards, usage } = deps;
  const now = utcText(nowMs);
  const facts = sourceFacts(nowMs);
  const ready = `st.state = 'ready' AND st.activity_id IS NOT NULL`;
  const owns = `EXISTS (SELECT 1 FROM collector_items ci WHERE ci.source_id = st.source_id AND ci.item_key = st.item_key
    AND ci.activity_id = st.activity_id AND ci.owner = 1)`;
  const ownerIs = (test) => `EXISTS (SELECT 1 FROM collector_items ci WHERE ci.activity_id = st.activity_id AND ci.owner = 1${test})`;
  const states = `(${owns} OR (${sourceFact('st', 'rec')} = 1 AND ${ownerIs(' AND ci.source_id = st.source_id')})
    OR (${sourceFact('st', 'curated')} = 1 AND NOT ${ownerIs('')}))`;
  // The owning item is the only one linked.
  const sole = `((SELECT count(*) FROM collector_items ci WHERE ci.activity_id = st.activity_id) = 1)`;
  const start = "json_extract(j.value, '$.start')";
  const day = "json_extract(j.value, '$.day')";
  const sameTime = `sessions.starts_at IS ${start} AND sessions.start_on IS CASE WHEN ${start} IS NULL THEN ${day} END`;
  const fact = (path) => `nullif(json_extract(u.record, '$.${path}'), '')`;
  // A venue in the register of stored places, by its new name, gives the map point and venue id of a place that changed.
  const moved = `(u.sole AND lower(${fact('place.name')}) <> lower(coalesce(activities.place_name, '')))`;
  const venue = (column) => `(SELECT v.${column} FROM activities v WHERE lower(v.place_name) = lower(${fact('place.name')}) AND v.city = activities.city
    AND v.latitude IS NOT NULL AND v.merged_into_id IS NULL ORDER BY v.id LIMIT 1)`;
  const point = (field, column) => `CASE
      WHEN u.sole AND json_extract(u.record, '$.place.lat') IS NOT NULL AND json_extract(u.record, '$.place.lon') IS NOT NULL THEN json_extract(u.record, '$.place.${field}')
      WHEN ${moved} THEN ${venue(column)} ELSE activities.${column} END`;
  // The owning records, with whether each is the only linked item and may give the activity its title.
  const owned = `(SELECT st.activity_id, st.record, ${sole} AS sole, ${sourceFact('st', 'area')} AS area,
      (${sourceFact('st', 'curated')} = 1 AND json_extract(st.record, '$.titleContacts') IS NULL) AS titled
    FROM collector_staging st WHERE ${ready} AND json_array_length(st.record, '$.sessions') > 0 AND ${owns}) u`;
  const newTitle = `(u.sole AND u.titled AND ${fact('title')} IS NOT NULL AND ${fact('title')} IS NOT activities.title)`;
  const newPlace = `(u.sole AND ${fact('place.name')} IS NOT NULL AND ${fact('place.name')} IS NOT activities.place_name)`;
  // Each activity's checked date is its own city's date.
  const dates = JSON.stringify(Object.fromEntries(AREA_LIST.map((a) => [a.key, localDate(nowMs, a.timeZone)])));
  const redrawn = `activities, ${owned}
       WHERE activities.id = u.activity_id AND collector_cards.activity_id = activities.id AND activities.merged_into_id IS NULL
         AND (${newTitle} OR ${newPlace})`;
  // The drawn cards that a changed title or place makes old, read before they are cleared so they leave KV too.
  const oldCards = [`SELECT collector_cards.kv_key FROM collector_cards, ${redrawn} AND collector_cards.kv_key IS NOT NULL`, facts];
  const statements = [
    [
      `UPDATE collector_items SET activity_id = st.activity_id, owner = 0
       FROM collector_staging st
       WHERE ${ready} AND collector_items.source_id = st.source_id AND collector_items.item_key = st.item_key AND collector_items.activity_id IS NULL`,
    ],
    [
      `INSERT OR IGNORE INTO sessions (activity_id, starts_at, start_on, ends_at, status, is_past)
       SELECT st.activity_id, ${start}, CASE WHEN ${start} IS NULL THEN ${day} END,
         CASE WHEN ${start} IS NOT NULL THEN json_extract(j.value, '$.end') END,
         json_extract(j.value, '$.status'),
         CASE WHEN coalesce(json_extract(j.value, '$.end'), ${start}, ${day} || 'T23:59:59Z') < ?2 THEN 1 ELSE 0 END
       FROM collector_staging st, json_each(st.record, '$.sessions') j
       WHERE ${ready} AND (${states} OR (${sourceFact('st', 'curated')} = 1 AND NOT (${start} IS NOT NULL AND ${NEAR_STORED('st.activity_id', start)})))`,
      facts, now,
    ],
    [
      `UPDATE OR IGNORE sessions SET status = json_extract(j.value, '$.status')
       FROM collector_staging st, json_each(st.record, '$.sessions') j
       WHERE ${ready} AND st.activity_id = sessions.activity_id AND ${sameTime}
         AND coalesce(sessions.status, 'live') <> coalesce(json_extract(j.value, '$.status'), 'live') AND ${states}`,
      facts,
    ],
    [
      `UPDATE sessions SET status = 'cancelled'
       FROM collector_staging st
       WHERE ${ready} AND st.activity_id = sessions.activity_id AND ${owns} AND ${sole}
         AND json_array_length(st.record, '$.sessions') BETWEEN 1 AND 59
         AND sessions.is_past = 0 AND sessions.status IS NOT 'cancelled'
         AND (sessions.starts_at > ?2 OR (sessions.starts_at IS NULL AND sessions.start_on >= ${sourceFact('st', 'day')}))
         AND NOT EXISTS (SELECT 1 FROM json_each(st.record, '$.sessions') j WHERE ${sameTime})`,
      facts, now,
    ],
    oldCards,
    [`UPDATE collector_cards SET kv_key = NULL, bytes = NULL, updated_at = ?2 FROM ${redrawn}`, facts, now],
    [
      `UPDATE OR IGNORE activities SET
         price_amount = coalesce(json_extract(u.record, '$.price.cents'), activities.price_amount),
         price_text = coalesce(json_extract(u.record, '$.price.text'), activities.price_text),
         last_checked_on = coalesce(json_extract(?2, '$.' || activities.city), activities.last_checked_on),
         link = CASE WHEN u.sole THEN coalesce(${fact('link')}, activities.link) ELSE activities.link END,
         title = CASE WHEN u.sole AND u.titled THEN coalesce(${fact('title')}, activities.title) ELSE activities.title END,
         place_name = CASE WHEN u.sole THEN coalesce(${fact('place.name')}, activities.place_name) ELSE activities.place_name END,
         address = CASE WHEN u.sole AND ${fact('place.address')} <> u.area THEN ${fact('place.address')} ELSE activities.address END,
         latitude = ${point('lat', 'latitude')},
         longitude = ${point('lon', 'longitude')},
         venue_id = CASE WHEN ${moved} THEN ${venue('venue_id')} ELSE activities.venue_id END
       FROM ${owned}
       WHERE activities.id = u.activity_id AND activities.merged_into_id IS NULL`,
      facts, dates,
    ],
    [statusFromSessions(`SELECT st.activity_id FROM collector_staging st WHERE ${ready} AND ${states}`, '?2'), facts, now],
    [
      `UPDATE OR IGNORE activities SET
         price_amount = json_extract(st.record, '$.price.cents'),
         price_text = coalesce(activities.price_text, json_extract(st.record, '$.price.text'))
       FROM collector_staging st
       WHERE ${ready} AND st.activity_id = activities.id AND activities.price_amount IS NULL
         AND json_extract(st.record, '$.price.cents') IS NOT NULL AND NOT ${owns}`,
    ],
    [
      `UPDATE collector_staging SET state = CASE WHEN reason LIKE 'joins activity %' THEN 'merged' ELSE 'live' END,
         reason = CASE WHEN reason LIKE 'joins activity %' THEN reason ELSE 'update of a stored activity' END, updated_at = ?1
       WHERE state = 'ready' AND activity_id IS NOT NULL RETURNING id`,
      now,
    ],
  ];
  const results = await db.batch(statements);
  for (const { kv_key: key } of results[statements.indexOf(oldCards)]) {
    if (!cards || !usage.has('kv_deletes', 1)) break;
    await cards.delete(key);
    usage.add('kv_deletes', 1);
  }
  return results.at(-1).length;
}
