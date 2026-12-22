// Small helpers for vectors: the activity vectors and the person vector ("Embedding" and "Learning from replies"
// in planning/03-architecture.md).
//
// A vector is stored as one BLOB of 32-bit floats, little-endian (the byte order of every machine Whim runs on).
// D1 hands a BLOB to the code as a plain Array of byte numbers, which is slow to read in bulk. So matching reads a
// vector with SQL hex(vector), and this file turns the hex text back into numbers. The Workers runtime has the
// native Uint8Array.fromHex. Node 24 does not, so the tests use the table below.

const HEX_DIGITS = new Uint8Array(128);
for (let i = 0; i < 16; i++) {
  HEX_DIGITS['0123456789abcdef'.charCodeAt(i)] = i;
  HEX_DIGITS['0123456789ABCDEF'.charCodeAt(i)] = i;
}

function bytesFromHexTable(hex) {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0, j = 0; j < out.length; i += 2, j++) out[j] = (HEX_DIGITS[hex.charCodeAt(i)] << 4) | HEX_DIGITS[hex.charCodeAt(i + 1)];
  return out;
}

const bytesFromHex = typeof Uint8Array.fromHex === 'function' ? (hex) => Uint8Array.fromHex(hex) : bytesFromHexTable;

// Hex text (as SQL hex() gives it) to a Float32Array. Returns null for an empty value or a length that is not a
// whole number of floats.
export function vectorFromHex(hex) {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length % 8 !== 0) return null;
  return new Float32Array(bytesFromHex(hex).buffer);
}

// A Float32Array as upper-case hex text, the form SQL hex() gives and X'...' reads.
export function vectorToHex(vector) {
  const bytes = new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  return out.toUpperCase();
}

// The dot product of two vectors of the same length.
export function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

// ---- Reading activity vectors ----

// Vectors already read, kept in memory between requests while the Worker's isolate lives ("To measure at build"
// under "Storage"). One cache per database binding, so two databases (as in the tests) never share vectors. Keyed by
// embedding version and activity id. A vector is made again inside one version only when its source text changes,
// and then an isolate that already holds the old vector keeps it until it ends. Isolates end often, so this is small.
const vectorCaches = new WeakMap();
// At most this many vectors per cache (4 KB each): about 16 MB, well inside an isolate's 128 MB.
const MAX_CACHED_VECTORS = 4000;

// Reads the vectors of the given activity ids in one embedding version, in one query whatever the number of ids.
// Returns Map(activityId -> Float32Array). An activity with no vector of that version is not in the map.
export async function readActivityVectors(db, version, ids) {
  let cache = vectorCaches.get(db);
  if (!cache) {
    cache = new Map();
    vectorCaches.set(db, cache);
  }
  const out = new Map();
  const missing = [];
  for (const id of ids) {
    const v = cache.get(`${version}|${id}`);
    if (v) out.set(id, v);
    else missing.push(id);
  }
  if (missing.length === 0) return out;
  const { results } = await db
    .prepare(
      `SELECT activity_id, hex(vector) AS vector_hex FROM activity_vectors
       WHERE embedding_version = ?1 AND activity_id IN (SELECT value FROM json_each(?2))`,
    )
    .bind(version, JSON.stringify(missing))
    .all();
  if (cache.size + results.length > MAX_CACHED_VECTORS) cache.clear();
  for (const row of results) {
    const v = vectorFromHex(row.vector_hex);
    if (!v) continue;
    out.set(row.activity_id, v);
    cache.set(`${version}|${row.activity_id}`, v);
  }
  return out;
}

// The vector scaled to length 1, as a new Float32Array. Returns null when the length is 0 or not finite.
export function scaleToUnit(values) {
  let sq = 0;
  for (let i = 0; i < values.length; i++) sq += values[i] * values[i];
  const length = Math.sqrt(sq);
  if (!(length > 0) || !Number.isFinite(length)) return null;
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = values[i] / length;
  return out;
}
