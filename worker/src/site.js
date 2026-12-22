// Public pages on whim.finlaycrasnier.com: home, privacy policy and terms of service.
// Google requires these before it publishes the sign-in app. Plain HTML, no scripts.
// index.js wraps each body in the Whim shell from brand.js. Every value here is fixed
// text written by us, so it is not escaped again.

import { MCP_RESOURCE_URL } from './brand.js';

const CONTACT = '<a href="mailto:57finlay@gmail.com">57finlay@gmail.com</a>';
const UPDATED = '<p class="meta">Last updated: 1 December 2026</p>';
const PRIVACY_UPDATED = '<p class="meta">Last updated: 12 December 2026</p>';

export const SITE_PAGES = Object.freeze({
  '/': {
    title: 'Whim',
    hero: true,
    body: `<h1>One good thing to do, whenever you have a moment.</h1>
<p class="lead">Whim recommends one activity at a time, through your AI agent.</p>
<h2 id="connect">Connect it to Muse</h2>
<ol class="steps" role="list" aria-labelledby="connect">
<li>In Muse, send this message:
<span class="say">Create a custom connector for this MCP server: <code class="url">${MCP_RESOURCE_URL.replace('://', '://<wbr>')}</code> and then start my Whim setup</span></li>
<li>Tap <strong>Connect</strong>.</li>
<li>On the Whim page, tap <strong>Allow</strong>.</li>
<li>Sign in with Google.</li>
</ol>
<p class="done">Muse then runs a short setup and sends your first pick.</p>`,
  },
  '/privacy': {
    title: 'Whim privacy policy',
    body: `<h1>Whim privacy policy</h1>
${PRIVACY_UPDATED}
<h2>What we collect</h2>
<ul>
<li>Your Google account ID, email address and name when you sign in.</li>
<li>The recommendations Whim shows you.</li>
<li>Your replies and feedback.</li>
<li>Facts about you: your home area, birth year, gender, how you get around, access needs, things to avoid and whether you drink.</li>
<li>The one question Whim may ask after a pick: which question it was, and whether your answer ruled out the pick.</li>
<li>The date and time of each request and the name of the app that made it.</li>
</ul>
<p>Your AI agent, such as Muse, sends Whim facts about you. It can do this even if you skip Whim's interview.</p>
<h2>How we use it</h2>
<p>To recommend activities and to improve the recommendations.</p>
<p>We do not sell your data, use it for advertising, or share it with anyone except the services that run Whim (Cloudflare hosts Whim and stores its data; Google handles sign-in).</p>
<p>We do not receive your Google password or access to your Google account beyond your name and email.</p>
<h2>Retention</h2>
<p>Whim keeps your activity history (the recommendations you saw, your replies, your feedback, and the time and app name of each request) so that its recommendations improve over time. Your activity history and your account record stay until you ask us to delete them. So do the facts about you.</p>
<h2>Your choices</h2>
<p>To delete your data or ask a question, email ${CONTACT}.</p>
<p>You can disconnect Whim from your agent at any time.</p>`,
  },
  '/terms': {
    title: 'Whim terms of service',
    body: `<h1>Whim terms of service</h1>
${UPDATED}
<p>Whim is an early test service, provided as is, free of charge, with no guarantee that it works or stays available.</p>
<p>Recommendations are suggestions only. Check details such as times, prices, safety and suitability yourself before you go.</p>
<p>Whim does not book or buy anything for you.</p>
<p>Do not misuse the service or try to access other people's data.</p>
<p>We may change or stop the service, or remove access, at any time.</p>
<p>Contact: ${CONTACT}.</p>`,
  },
});
