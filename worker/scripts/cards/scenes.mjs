// The scene a card shows when its record has no usable photo. The scenes are flat SVGs in
// planning/design/scenes/scenes.js. An activity takes the scene its id is listed under in scene-map.js (written by
// assign.py). Every other record takes a scene from its kind, genre, title and place, by the keyword rules in
// event-scene.mjs (a line-for-line port of event_scene() in assign.py, shared with the collector Worker).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { FALLBACK_SCENE, eventScene } from './event-scene.mjs';

const require = createRequire(import.meta.url);
const SCENES_DIR = fileURLToPath(new URL('../../../planning/design/scenes/', import.meta.url));
export const { SCENE } = require(`${SCENES_DIR}scenes.js`);
const { SCENE_MAP } = require(`${SCENES_DIR}scene-map.js`);

const BY_ID = new Map();
for (const [key, entry] of Object.entries(SCENE_MAP)) for (const id of entry.activities) BY_ID.set(id, key);

export { FALLBACK_SCENE, eventScene };

// The scene key for a record: its listed activity scene, else the keyword rules, else the fallback.
export function sceneFor(record) {
  const listed = BY_ID.get(record.id);
  if (listed) return listed;
  const key = eventScene(record);
  return Object.prototype.hasOwnProperty.call(SCENE, key) ? key : FALLBACK_SCENE;
}
