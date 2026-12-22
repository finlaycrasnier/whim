// The two interview pictures (see "Onboarding" in planning/03-architecture.md).
// Each picture shows eight real San Francisco activities. `id` is the activity's public id in the
// database, `label` is the short name drawn on the tile, `colour` is the tile's fill and `icon` is the
// small drawing to the right of the label. A tile's number is its position in its picture, starting at 1. The
// picture shows the number, so the person can answer with numbers or in their own words.
// scripts/build-interview-pictures.mjs draws the pictures from this file, so the tiles in the image
// and the tiles the tool lists are always the same.
//
// The activities run all year or repeat every week or month, so the pictures do not go out of date.
// Picture 1 has one activity from each of eight kinds. Picture 2 holds activities that split people.

const tile = (id, label, colour, icon) => Object.freeze({ id, label, colour, icon });

export const INTERVIEW_PICTURES = Object.freeze([
  Object.freeze({
    picture: 1,
    key: 'interview1',
    mascot: 'beam',
    question: 'Which of these would you do?',
    ask: 'which of these they would do',
    tiles: Object.freeze([
      tile('sf22', 'Clifftop coast walk', '#d6efcf', '🌊'),
      tile('sf2719', 'Roller disco', '#ffd3e2', '🛼'),
      tile('sf1002', 'Modern art museum', '#e6dcf7', '🖼️'),
      tile('sf14', 'Farmers market', '#ffe6a8', '🥕'),
      tile('sf0989', 'Live jazz night', '#f6dcc6', '🎷'),
      tile('sf17', 'Food bank shift', '#dfe9d2', '🥫'),
      tile('sf1000', 'Mini golf', '#cfe8fb', '⛳'),
      tile('sf0991', 'Japanese baths', '#ffd9cf', '♨️'),
    ]),
  }),
  Object.freeze({
    picture: 2,
    key: 'interview2',
    mascot: 'kite',
    question: 'Which of these would you not do?',
    ask: 'which of these they would not do, and whether there is anything Whim should never suggest',
    tiles: Object.freeze([
      tile('sf0055', 'Karaoke', '#ffd3e2', '🎤'),
      tile('sf1104', '8am run club', '#ffe6a8', '🏃'),
      tile('sf0293', 'Goth club night', '#e6dcf7', '🦇'),
      tile('sf0581', 'Street open mic', '#ffd9cf', '🎸'),
      tile('sf0996', 'Climbing wall', '#dfe9d2', '🧗'),
      tile('sf0117', 'Silent meditation', '#d6efcf', '🧘'),
      tile('sf0614', 'Swing dancing', '#cfe8fb', '💃'),
      tile('sf1029', 'Life drawing', '#f6dcc6', '✏️'),
    ]),
  }),
]);
