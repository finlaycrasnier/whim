// The words of the design page: the forks, what settled them and what broke. figures.mjs draws them and build.mjs puts the page together.
// Each fact here also stands in ARCHITECTURE.md or planning/03-architecture.md. FACTS at the end lists the numbers, and the build stops when ARCHITECTURE.md no longer holds one.

export const FORCES = {
  trust: ['Trust is easy to lose', 'A weak pick you never asked for costs trust. A quiet day costs nothing.'],
  quiet: ['Say very little', 'If a question can wait, it waits. If a message can go, it goes.'],
  voice: ['Someone else does the talking', 'Whim speaks through an AI agent. It can ask the agent to behave a certain way and cannot force it.'],
  free: ['Spend nothing', 'There is no payment card on the account. When a free limit runs out, Whim stops.'],
};

// kind: yes = what I chose, tried = built first and dropped, no = ruled out
export const FORKS = [
  {
    id: 'product', short: 'Does it need to be a product?', q: 'Did this need to be a product at all?', forces: ['voice'], refs: ['1.1', '1.2', '1.3'],
    options: [
      ['tried', 'A file of instructions for the agent', 'It remembers nothing between runs, so it can’t learn from a reply.'],
      ['no', 'An app', 'The agent already has the conversation, the calendar and your attention. An app starts with none of them.'],
      ['yes', 'A service that sits behind the agent', 'Whim keeps the catalogue, the history and the choice. The agent keeps the conversation.'],
    ],
    think: [
      'The first version of Whim was a text file that told an agent how to recommend something. But an agent can already search the web for things to do. It finds whatever is ticketed and well promoted, gives a different answer each time, and never hears how the last one went.',
      'So the part worth building was the memory: a catalogue that includes a walk in the park as well as a concert, a history for each person, and a record of how each outing went.',
    ],
    fig: 'split', cost: 'Keeping the catalogue fresh is most of the work, and I depend on how someone else’s agent behaves.',
  },
  {
    id: 'moment', short: 'Who picks the moment?', q: 'Who decides when a pick arrives?', forces: ['voice', 'trust'], refs: ['2.6', '2.8'],
    options: [
      ['no', 'A fixed time each day', 'Simple, but Whim can’t see your day.'],
      ['no', 'Whim, whenever it finds something good', 'A connector can only answer a call. It can’t start a conversation.'],
      ['yes', 'The agent picks the moment, and Whim sets a deadline', 'The agent checks in once a day, at a time it chooses.'],
    ],
    think: [
      'Each side knows half of what it takes. The agent sees your calendar and the chat. Whim knows when the event starts, how long the trip takes and when booking closes. So Whim answers the daily check with a pick and a send-by time, and leaves the rest to the agent.',
      'The agent then reports whether it sent the pick. Without that report, a pick you ignored looks the same as one that never reached you.',
    ],
    fig: 'deadline', cost: 'Daily picks depend on the agent’s own scheduler. It once made a single pick and never called again, so Whim now tells the agent when it has heard nothing for 3 days.',
  },
  {
    id: 'calendar', short: 'Who checks the calendar?', q: 'Who checks the calendar?', forces: ['quiet', 'voice'], refs: ['2.7', '12.1'],
    options: [
      ['no', 'The agent, one suggestion at a time', 'Three clashes in a row, and a busy person gets nothing.'],
      ['no', 'Whim, by reading your calendar', 'It would see everything in there, and all it needs is the gaps.'],
      ['yes', 'The agent sends your free times, and Whim filters on them', 'Whatever comes back fits a gap.'],
    ],
    think: [
      'I turned the question round. Whim starts from your free time and looks for what fits, so nothing has to be checked afterwards. The free times reach weeks ahead, which also lets Whim suggest a concert next month.',
    ],
    fig: 'calls', cost: 'The agent decides what counts as free, and Whim can’t check it.',
  },
  {
    id: 'facts', short: 'Can a model be trusted with facts?', q: 'Can a model be trusted with facts?', forces: ['trust'], refs: ['5.2', '5.3', '7.2'],
    options: [
      ['tried', 'Let AI agents read the pages and fill in each record', 'They filled gaps with guesses: “free” for volunteering, or opening hours copied from another day.'],
      ['yes', 'A fact needs a source, and a gap stays empty', 'Whim says what it doesn’t know, such as “step-free access not confirmed”.'],
    ],
    think: [
      'A wrong price or a locked door costs more trust than a missing fact. So plain code reads the facts wherever a page makes that possible. If a model reads one, it has to return the exact words it read, and a script checks that those words are on the page.',
      'Models do write the descriptions. Those are marked as Whim’s own.',
    ],
    fig: 'quote', cost: 'The gaps show. On 22 December 2026, 78% of live activities had a price.',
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
      'On the first day, all Whim has is how you answered two pictures like the one below. Each activity has a short text that covers what you do, the effort, the mood and who goes. An encoder turns that text into 512 numbers, and activities that feel alike end up close together. Your taste is the average of what you liked.',
      'The writing turned out to matter a lot. Listings are written in different styles, and an encoder groups text by style as well as by meaning. When a model rewrote each one in the same fixed order, the matches improved from 1.36 to 1.76 out of 3 in a blind test.',
      'One gap was left. An average can’t hold a dislike, so a love of music could send a loud gig to someone who hates noise. A small model therefore reads your stated dislikes against the top five. It can lower a score and never raise one.',
    ],
    fig: 'match', cost: 'A list of numbers has no labels, so Whim can’t tell you which quality drove a pick. The test was also small: 40 activities, judged by AI.',
  },
  {
    id: 'bar', short: 'When should it stay quiet?', q: 'When should Whim say nothing?', forces: ['trust', 'quiet'], refs: ['7.7', '6.11'],
    options: [
      ['no', 'Never: send the best one each day', 'On a poor day the best one is still poor.'],
      ['no', 'When a pick isn’t among your top few', 'A rank holds back a good seventh choice, and sends the favourite of someone who likes nothing on offer.'],
      ['yes', 'When nothing scores above 0.5, for anyone', 'The same bar for every person.'],
    ],
    think: [
      'My standard was that a pick doesn’t have to be perfect, and a bad one must not go out. That only works if “bad” means the same for everyone, which rules out a bar based on rank. The score is built so that an average activity gets exactly 0.5, so 0.5 became the bar.',
      'If you ask for a pick there is no bar. You asked, and a fair suggestion is better than none.',
    ],
    fig: 'bar', cost: 'Someone with narrow tastes hears from Whim less often, and some days bring no pick.',
  },
  {
    id: 'price', short: 'How much should price count?', q: 'How much should price count?', forces: ['trust'], refs: ['7.3', '7.6', '10.5'],
    options: [
      ['no', 'Compare it with similar activities', 'A $72 bath house looks cheap when most cost $80, so expensive kinds win as often as cheap ones.'],
      ['no', 'Cut off everything above a limit', 'If you never set a limit, that hides a great night out.'],
      ['yes', 'Compare it with what you usually spend', 'A higher price lowers the score, and a strong match can still win.'],
    ],
    think: [
      'I wanted most picks to be cheap or medium, with a big one now and then. Above your usual spend, the score halves each time the price goes up by that amount again. On a “go big” day Whim drops the penalty. The chance of one starts at zero after a big pick and reaches certain after 14 days.',
      'If you do set a limit, it is a rule. Whim never goes over it.',
    ],
    fig: 'price', cost: 'Everyone starts at their city’s typical spend ($28 in San Francisco, £17 in London, £18 in Watford), and it takes five dearer yeses to move it.',
  },
  {
    id: 'silence', short: 'What does silence mean?', q: 'What does silence mean?', forces: ['quiet', 'voice'], refs: ['2.9', '10.3', '10.4'],
    options: [
      ['no', 'You want fewer, so stop after three ignored picks', 'You can read a pick every day and never reply. That isn’t a request for fewer.'],
      ['no', 'You dislike it, so avoid that kind', 'You may have been busy.'],
      ['yes', 'Nothing, until you say so', 'Only you can stop the daily pick.'],
    ],
    think: [
      'An outing you would repeat counts most. A yes counts for less, because some yeses are polite. No reply counts for nothing.',
      'A “no” isn’t permanent either. You might turn down a jazz night because of the venue, the price or the day. Whim rules something out for good only when you tell it to.',
    ],
    fig: 'weights', cost: 'Someone who has lost interest keeps getting picks until they say stop.',
  },
  {
    id: 'free', short: 'Can it run for nothing?', q: 'Could the whole thing run for nothing?', forces: ['free'], refs: ['4.1', '5.11', '11.1', '11.2', '11.5'],
    options: [
      ['no', 'A hosted Postgres database', 'Thirteen parts of that design existed only to connect a database outside Cloudflare.'],
      ['no', 'A small server, or a script on my Mac', 'One more thing to pay for or look after.'],
      ['yes', 'Cloudflare’s free plan for everything', 'Past a limit it refuses the request and sends no bill.'],
    ],
    think: [
      'The free limits shape half the system. The tightest one is 10 milliseconds of computing time for each request. Five separate decisions come from that number.',
      'The first limit to run out would have been database reads. One pick looked at up to 165,000 rows, which allowed about 14 daily users. Two indexes and a rewritten query cut that to about 29,000 rows, enough for about 70.',
    ],
    fig: 'limits', cost: 'Sites change their layouts and nobody repairs the parsers, so the catalogue will thin over time.',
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
  ['Muse refused Whim’s answers. They told it what to do next, which looks like a prompt injection.', 'Answers now carry data only. The rules moved to the tool descriptions.', '2.2'],
  ['A collection run had a target per batch, and dropped about 940 items to hit it.', 'No more targets. A run takes everything on the list.', '5.5'],
  ['Eight basketball games had the right opponent and the wrong date.', 'A correction updates the same record, so the wrong game can’t stay live beside the right one.', '4.8'],
  ['A note in Muse’s memory switched Whim off for two days, and left no trace.', 'Whim stores the pause itself.', '2.9'],
  ['The collector hit its own read cap and stopped for two days. Nobody noticed.', 'It emails me after a bad day, and says “all fine” on Mondays so that silence tells me something.', '5.14'],
  ['San Francisco’s sources always went first, so London’s and Watford’s never ran.', 'All due sources start together, and the cities take turns.', '11.5a'],
  ['Two full reloads used the day’s 100,000 database writes, and every write failed until midnight UTC.', 'A load writes only what changed. If writes do run out, you still get a pick when you ask.', '11.7'],
];

export const UNSURE = [
  ['The score’s weights', 'Most are first guesses.', 'About 30 yeses with a known outcome', '10.3'],
  ['How popular something is', 'A model’s estimate from 1 to 5.', 'Five people have replied about an activity', '10.6'],
  ['One average for each person’s taste', 'It blurs someone who likes both boxing and pottery.', 'There are enough replies to split it', '10.2'],
  ['The free plan', 'Enough for about 70 daily users.', 'The database nears 500 MB, or a pick needs more computing time', '11.1'],
];

// Numbers the page prints, as ARCHITECTURE.md writes them.
export const FACTS = ['(78%)', '| 1.36 |', '| 1.76 |', '| 0.401 |', '| 0.283 |', '| 0.362 |', '| 0.412 |', '| 0.430 |', '165,000', '29,000', 'about 14 daily users', 'about 70 users',
  '$28 in San Francisco', '£17 in London', '£18 in Watford', '500 MB', 'about 30 yeses', 'five people', '940 items', 'eight basketball games', 'for 3 days', '100,000 row writes', '60 minutes',
  '÷ 14', 'keeps 74%', '$100 keeps 17%', 'Thirteen parts', '10 ms of CPU', '512 of their 1,024', 'five at most', 'For 40 of them', 'final score is 0.56', 'the middle step gives 0.76'];
