// Whim admin Worker entry. The sign-in checks live in auth.js.
// workerd treats every named export of the entry module as an entrypoint,
// so this file exports only the default handler.

import { handle, refuse } from './auth.js';

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env);
    } catch (err) {
      console.error('admin: unexpected error', (err && err.name) || 'Error');
      return refuse(500, 'Server error.');
    }
  },
};
