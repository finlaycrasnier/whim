// The words of the design page: the forks, what settled them and what broke. figures.mjs draws them and build.mjs puts the page together.
// Each fact here also stands in ARCHITECTURE.md or planning/03-architecture.md. FACTS at the end lists the numbers, and the build stops when ARCHITECTURE.md no longer holds one.

export const FORCES = {
  trust: ['Trust is easy to lose', 'If Whim sends you something weak that you never asked for, you trust it a bit less. If it sends nothing that day, you’ve lost nothing.'],
  quiet: ['Say very little', 'I cut every message I could, and Whim only asks a question when a pick needs the answer.'],
  voice: ['Someone else does the talking', 'Whim speaks through an AI agent (Muse, for now). It can ask the agent to behave a certain way, but can’t force it.'],
  free: ['Spend nothing', 'There’s no payment card on the account, so when a free limit runs out, Whim stops.'],
};

// kind: yes = what I chose, tried = built first and dropped, no = ruled out
export const FORKS = [
  {
    id: 'product', short: 'Does it need to be a product?', q: 'Did this need to be a product at all?', forces: ['voice'], refs: ['1.1', '1.2', '1.3'],
    options: [
      ['tried', 'A file of instructions for the agent', 'It remembers nothing between runs, so it can’t learn from a reply.'],
      ['no', 'An app', 'The agent already has the conversation, the calendar and your attention, and an app would start with none of them.'],
      ['yes', 'A service that sits behind the agent', 'Whim keeps the catalogue, the history and the choice. The agent keeps the conversation.'],
    ],
    think: [
      'Whim started as a text file that told an agent how to recommend something. The problem is that an agent can already search the web for things to do; it finds whatever is ticketed and well promoted, gives a different answer each time, and never hears how the last one went.',
      'So the bit worth building was the memory: a catalogue with walks in the park as well as concerts, a history for each person, and a record of how each outing went.',
    ],
    fig: 'split', cost: 'Keeping the catalogue fresh is most of the work, and I depend on how someone else’s agent behaves.',
  },
  {
    id: 'moment', short: 'Who picks the moment?', q: 'Who decides when a pick arrives?', forces: ['voice', 'trust'], refs: ['2.6', '2.8'],
    options: [
      ['no', 'A fixed time each day', 'Simple, but it ignores what your day looks like.'],
      ['no', 'Whim, whenever it finds something good', 'A connector can only answer when it’s called, so it can’t start a conversation.'],
      ['yes', 'The agent picks the moment, and Whim sets a deadline', 'The agent checks in once a day, at a time it chooses.'],
    ],
    think: [
      'The agent and Whim each know half of what’s needed. The agent can see your calendar and the chat; Whim knows when the event starts, how long it takes to get there and when booking closes. So the agent checks in once a day, Whim answers with a pick and a time to send it by, and the agent does the rest.',
      'It then tells Whim whether it sent the pick. Without that, a pick you ignored would look the same as one that never reached you.',
    ],
    fig: 'deadline', cost: 'Daily picks depend on the agent’s own scheduler. It once made a single pick and never called again, so Whim now tells the agent when it’s heard nothing for 3 days.',
  },
  {
    id: 'calendar', short: 'Who checks the calendar?', q: 'Who checks the calendar?', forces: ['quiet', 'voice'], refs: ['2.7', '12.1'],
    options: [
      ['no', 'The agent, one suggestion at a time', 'If you’re busy, three clashes in a row and you get nothing.'],
      ['no', 'Whim, by reading your calendar', 'It would see everything in there, when all it needs is the gaps.'],
      ['yes', 'The agent sends your free times, and Whim filters on them', 'Anything Whim sends back already fits a gap.'],
    ],
    think: [
      'I flipped this one round. Whim starts with the times you’re free and looks for something that fits, so there’s nothing to check afterwards. The agent sends your free times for weeks ahead, which means Whim can also suggest a concert next month.',
    ],
    fig: 'calls', cost: 'The agent decides what counts as free, and Whim has no way to check.',
  },
  {
    id: 'facts', short: 'Can a model be trusted with facts?', q: 'Can a model be trusted with facts?', forces: ['trust'], refs: ['5.2', '5.3', '7.2'],
    options: [
      ['tried', 'Let AI agents read the pages and fill in each record', 'They guessed to fill the gaps (“free” for volunteering, or opening hours copied from another day).'],
      ['yes', 'A fact needs a source, and a gap stays empty', 'Whim says what it doesn’t know, such as “step-free access not confirmed”.'],
    ],
    think: [
      'A wrong price or a locked door does more damage than a missing fact. So plain code reads the facts wherever the page allows it, and if a model has to read one, it must return the exact words it read and a script checks those words are on the page.',
      'Models still write the descriptions, which are marked as Whim’s own.',
    ],
    fig: 'quote', cost: 'You can see the gaps: on 22 December 2026, 78% of live activities had a price.',
  },
  {
    id: 'taste', short: 'How do you match a stranger?', q: 'How do you match someone you know almost nothing about?', forces: ['trust', 'free'], refs: ['6.3', '6.5', '6.10', '7.8'],
    options: [
      ['no', 'Mark every activity on about 20 qualities', 'A fixed list covers only what is on it, and each new quality means reading everything again.'],
      ['no', 'Ask a large model to choose', 'In the closest published test it ranked below a small encoder, and below plain keyword search.'],
      ['no', 'Train a model on replies', 'That needs a lot of replies, and Whim has two users.'],
      ['yes', 'Compare short texts about how each activity feels', 'It works from the first day, with no training.'],
    ],
    think: [
      'On your first day, all Whim has is how you answered two pictures like the one below. Every activity has a short text about what you do, how much effort it takes, the mood and who goes. An encoder turns that text into 512 numbers, so activities that feel alike end up close together, and your taste is the average of the ones you liked.',
      'How those texts are written matters a lot. Listings come in all sorts of styles, and an encoder groups them by style as well as by meaning. I had a model rewrite each one in the same fixed order, and the matches went from 1.36 to 1.76 out of 3 in a blind test.',
      'That still left a gap: an average can’t hold a dislike, so if you love music but hate noise, you could be sent a loud gig. A small model now reads your stated dislikes against the top five; it can lower a score, but never raise one.',
    ],
    fig: 'match', cost: 'A list of numbers has no labels, so Whim can’t tell you which quality drove a pick. The test was also small (40 activities, judged by AI).',
  },
  {
    id: 'bar', short: 'When should it stay quiet?', q: 'When should Whim say nothing?', forces: ['trust', 'quiet'], refs: ['7.7', '6.11'],
    options: [
      ['no', 'Never: send the best one each day', 'On a bad day, the best one is still bad.'],
      ['no', 'When a pick isn’t among your top few', 'It would hold back a good seventh choice, and still send a pick to someone who likes nothing on offer.'],
      ['yes', 'When nothing scores above 0.5, for anyone', 'Everyone gets the same bar.'],
    ],
    think: [
      'A pick doesn’t have to be perfect, but a bad one must not go out. For that to work, “bad” has to mean the same thing for everyone, so I couldn’t base the bar on rank. The score is built so that an average activity gets exactly 0.5, so I made 0.5 the bar.',
      'There’s no bar when you ask for a pick, because a fair suggestion is better than none.',
    ],
    fig: 'bar', cost: 'If you have narrow tastes you’ll hear from Whim less often, and some days bring no pick.',
  },
  {
    id: 'price', short: 'How much should price count?', q: 'How much should price count?', forces: ['trust'], refs: ['7.3', '7.6', '10.5'],
    options: [
      ['no', 'Compare it with similar activities', 'A $72 bath house looks cheap when most cost $80, so expensive kinds win as often as cheap ones.'],
      ['no', 'Cut off everything above a limit', 'If you never set a limit, that hides a great night out.'],
      ['yes', 'Compare it with what you usually spend', 'A higher price lowers the score, but a strong match can still win.'],
    ],
    think: [
      'I wanted most picks to be cheap or medium, with a big one now and then. Above your usual spend, the score halves each time the price goes up by that amount again. Every so often you get a “go big” day, when Whim drops the penalty; the chance starts at zero after a big pick and reaches certain after 14 days.',
      'If you do set a limit, Whim treats it as a rule and never goes over it.',
    ],
    fig: 'price', cost: 'Everyone starts at their city’s typical spend ($28 in San Francisco, £17 in London, £18 in Watford), and it takes five dearer yeses to move it.',
  },
  {
    id: 'silence', short: 'What does silence mean?', q: 'What does silence mean?', forces: ['quiet', 'voice'], refs: ['2.9', '10.3', '10.4'],
    options: [
      ['no', 'You want fewer, so stop after three ignored picks', 'You might read every pick and never reply, which doesn’t mean you want fewer.'],
      ['no', 'You dislike it, so avoid that kind', 'You may have been busy.'],
      ['yes', 'Nothing, until you say so', 'Only you can stop the daily pick.'],
    ],
    think: [
      'An outing you’d do again counts the most. A yes counts for less (some people are just being polite), and no reply counts for nothing.',
      'A “no” doesn’t last forever either. You might turn down a jazz night because of the venue, the price or the day, so Whim only rules something out for good when you tell it to.',
    ],
    fig: 'weights', cost: 'If you’ve lost interest, you keep getting picks until you say stop.',
  },
  {
    id: 'free', short: 'Can it run for nothing?', q: 'Could the whole thing run for nothing?', forces: ['free'], refs: ['4.1', '5.11', '11.1', '11.2', '11.5'],
    options: [
      ['no', 'A hosted Postgres database', 'Thirteen parts of that design were only there to connect a database outside Cloudflare.'],
      ['no', 'A small server, or a script on my Mac', 'One more thing to pay for or look after.'],
      ['yes', 'Cloudflare’s free plan for everything', 'If I go past a limit, it refuses the request and never sends a bill.'],
    ],
    think: [
      'The free limits shaped a lot of the system. The tightest is 10 milliseconds of computing time per request, and five separate decisions come from that one number.',
      'Database reads would have run out first. One pick looked at up to 165,000 rows, which allowed about 14 daily users. Two new indexes and a rewritten query got that down to about 29,000 rows, enough for about 70.',
    ],
    fig: 'limits', cost: 'Sites change their layouts and I’m no longer repairing the parsers, so the catalogue will thin out over time.',
  },
];

// One daily pick from the live log, San Francisco, 21 December 2026 (counts only). The three "out" numbers and the last "left" add up to the first.
export const PICK = [
  [3882, 'activities in the San Francisco catalogue', ''],
  [3753, 'have the basics', '129 have no usable link, place or time'],
  [245, 'fit the free time', '3,508 are over, sold out, closed, or don’t fit the gaps'],
  [224, 'are fresh', '21 were shown or suggested lately, share a venue with a recent pick, or were ruled out'],
  [5, 'make the shortlist', 'the best five by score, which a model reads against stated dislikes'],
  [1, 'sent, with a score of 0.79', 'the bar is 0.5'],
];

export const BROKE = [
  ['Muse refused Whim’s answers, because they told it what to do next and that looks like a prompt injection.', 'Answers now only carry data, and the rules moved to the tool descriptions.', '2.2'],
  ['I gave each batch of collecting a target, and about 940 items got dropped to hit it.', 'There are no targets now, so a run takes everything on the list.', '5.5'],
  ['Eight basketball games had the right opponent and the wrong date.', 'A correction updates the same record, so the wrong game can’t stay live next to the right one.', '4.8'],
  ['A note in Muse’s memory switched Whim off for two days and left no trace.', 'Whim now stores the pause itself.', '2.9'],
  ['The collector hit its own read cap and stopped for two days without anyone noticing.', 'It emails me once when something serious breaks, like a whole city going quiet. Smaller faults stay in the log.', '5.14'],
  ['San Francisco’s sources always went first, so the London and Watford ones never ran.', 'All the sources that are due start together, and the cities take turns.', '11.5a'],
  ['Two full reloads used the day’s 100,000 database writes, so every write failed until midnight UTC.', 'A load only writes what changed, and if writes do run out you still get a pick when you ask.', '11.7'],
];

export const UNSURE = [
  ['The score’s weights', 'Mostly first guesses.', 'About 30 yeses with a known outcome', '10.3'],
  ['How popular something is', 'A model’s estimate from 1 to 5.', 'Five people have replied about an activity', '10.6'],
  ['One average for each person’s taste', 'It blurs someone who likes both boxing and pottery.', 'There are enough replies to split it', '10.2'],
  ['The free plan', 'Enough for about 70 daily users.', 'The database nears 500 MB, or a pick needs more computing time', '11.1'],
];

// Numbers the page prints, as ARCHITECTURE.md writes them.
export const FACTS = ['(78%)', '| 1.36 |', '| 1.76 |', '| 0.401 |', '| 0.283 |', '| 0.362 |', '| 0.412 |', '| 0.430 |', '165,000', '29,000', 'about 14 daily users', 'about 70 users',
  '$28 in San Francisco', '£17 in London', '£18 in Watford', '500 MB', 'about 30 yeses', 'five people', '940 items', 'eight basketball games', 'for 3 days', '100,000 row writes', '60 minutes',
  '÷ 14', 'keeps 74%', '$100 keeps 17%', 'Thirteen parts', '10 ms of CPU', '512 of their 1,024', 'five at most', 'For 40 of them', 'final score is 0.56', 'the middle step gives 0.76'];
