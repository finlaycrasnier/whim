// Written by assign.py. Scene key to label, what it covers, the activity ids
// that use it, and how many events the keyword rules send to it.
(function (root) {
  const SCENE_MAP = {
 "arcade": {
  "n": 1,
  "label": "Arcade",
  "covers": "Arcades and pinball. Kept from the onboarding sketch.",
  "activities": [
   "sf24"
  ],
  "events": 0,
  "eventsNoPhoto": 0
 },
 "cellar": {
  "n": 2,
  "label": "Cellar bar",
  "covers": "Wine, whisky and cocktail tastings, bars, mixers and other socials. Kept from the onboarding sketch.",
  "activities": [
   "sf07"
  ],
  "events": 198,
  "eventsNoPhoto": 21
 },
 "museum": {
  "n": 3,
  "label": "Museum",
  "covers": "Museums you can visit any open day.",
  "activities": [
   "sf25",
   "sf0999",
   "sf1002",
   "sf1003",
   "sf1004",
   "sf1006",
   "sf1007",
   "sf2725"
  ],
  "events": 0,
  "eventsNoPhoto": 0
 },
 "gallery": {
  "n": 4,
  "label": "Gallery",
  "covers": "Exhibitions, galleries, installations and murals.",
  "activities": [
   "sf0987",
   "sf0992",
   "sf1001",
   "sf1008",
   "sf2718",
   "sf2720",
   "sf2721",
   "sf2722",
   "sf2723",
   "sf2724"
  ],
  "events": 46,
  "eventsNoPhoto": 2
 },
 "science": {
  "n": 5,
  "label": "Science museum",
  "covers": "Science museums and their night events.",
  "activities": [
   "sf03",
   "sf18",
   "sf0998",
   "sf1005"
  ],
  "events": 0,
  "eventsNoPhoto": 0
 },
 "market": {
  "n": 6,
  "label": "Farmers market",
  "covers": "Weekly farmers markets.",
  "activities": [
   "sf14",
   "sf0112",
   "sf0113",
   "sf0114",
   "sf0221",
   "sf0223",
   "sf0224"
  ],
  "events": 0,
  "eventsNoPhoto": 0
 },
 "fair": {
  "n": 7,
  "label": "Street fair",
  "covers": "Holiday markets, night markets, street fairs and festivals.",
  "activities": [
   "sf13",
   "sf30",
   "sf0115",
   "sf0116",
   "sf0357",
   "sf0388"
  ],
  "events": 41,
  "eventsNoPhoto": 1
 },
 "climbing": {
  "n": 8,
  "label": "Climbing gym",
  "covers": "Climbing and bouldering gyms.",
  "activities": [
   "sf26",
   "sf0988",
   "sf0995",
   "sf0996",
   "sf0997"
  ],
  "events": 0,
  "eventsNoPhoto": 0
 },
 "bathhouse": {
  "n": 9,
  "label": "Bathhouse",
  "covers": "Bathhouses, banyas and spa soaks.",
  "activities": [
   "sf20",
   "sf27",
   "sf28",
   "sf0991"
  ],
  "events": 1,
  "eventsNoPhoto": 0
 },
 "coast": {
  "n": 10,
  "label": "Coast trail",
  "covers": "Coastal trails, beaches and clifftop walks.",
  "activities": [
   "sf22",
   "sf23"
  ],
  "events": 9,
  "eventsNoPhoto": 1
 },
 "redwoods": {
  "n": 11,
  "label": "Forest and garden",
  "covers": "Redwood forests, parks, gardens and nature walks.",
  "activities": [
   "sf21"
  ],
  "events": 42,
  "eventsNoPhoto": 4
 },
 "lights": {
  "n": 12,
  "label": "Light show",
  "covers": "Night light trails in gardens and the zoo.",
  "activities": [
   "sf12",
   "sf0993"
  ],
  "events": 0,
  "eventsNoPhoto": 0
 },
 "bowling": {
  "n": 13,
  "label": "Bowling",
  "covers": "Bowling alleys and bowling nights.",
  "activities": [
   "sf19",
   "sf0994"
  ],
  "events": 1,
  "eventsNoPhoto": 0
 },
 "minigolf": {
  "n": 14,
  "label": "Mini golf",
  "covers": "Mini golf.",
  "activities": [
   "sf1000"
  ],
  "events": 0,
  "eventsNoPhoto": 0
 },
 "skating": {
  "n": 15,
  "label": "Roller skating",
  "covers": "Roller rinks and roller discos.",
  "activities": [
   "sf2719"
  ],
  "events": 13,
  "eventsNoPhoto": 0
 },
 "jazz": {
  "n": 16,
  "label": "Jazz",
  "covers": "Jazz clubs, trios and quartets, jazz in bookshops.",
  "activities": [
   "sf0989",
   "sf0990"
  ],
  "events": 157,
  "eventsNoPhoto": 40
 },
 "food": {
  "n": 17,
  "label": "Food",
  "covers": "Restaurants, oyster bars, cooking classes and food events.",
  "activities": [
   "sf29"
  ],
  "events": 104,
  "eventsNoPhoto": 3
 },
 "games": {
  "n": 18,
  "label": "Games",
  "covers": "Chess, board games, trivia and game nights.",
  "activities": [
   "sf16"
  ],
  "events": 52,
  "eventsNoPhoto": 10
 },
 "volunteer": {
  "n": 19,
  "label": "Volunteering",
  "covers": "Food bank shifts and other volunteering.",
  "activities": [
   "sf17"
  ],
  "events": 43,
  "eventsNoPhoto": 3
 },
 "run": {
  "n": 20,
  "label": "Running",
  "covers": "Run clubs, fun runs and track sessions.",
  "activities": [
   "sf0222"
  ],
  "events": 12,
  "eventsNoPhoto": 4
 },
 "gig": {
  "n": 21,
  "label": "Live band",
  "covers": "Concerts and gigs by bands and singers.",
  "activities": [],
  "events": 578,
  "eventsNoPhoto": 201
 },
 "dj": {
  "n": 22,
  "label": "Club night",
  "covers": "DJ sets, club nights and dance parties.",
  "activities": [],
  "events": 476,
  "eventsNoPhoto": 125
 },
 "comedy": {
  "n": 23,
  "label": "Comedy",
  "covers": "Stand-up, improv, sketch, open mics and karaoke.",
  "activities": [],
  "events": 376,
  "eventsNoPhoto": 87
 },
 "film": {
  "n": 24,
  "label": "Film",
  "covers": "Film screenings.",
  "activities": [],
  "events": 243,
  "eventsNoPhoto": 14
 },
 "theater": {
  "n": 25,
  "label": "Stage",
  "covers": "Theatre, ballet, opera, orchestras and recitals.",
  "activities": [],
  "events": 254,
  "eventsNoPhoto": 68
 },
 "yoga": {
  "n": 26,
  "label": "Yoga",
  "covers": "Yoga, meditation, sound baths, breathwork and dance classes.",
  "activities": [],
  "events": 176,
  "eventsNoPhoto": 20
 },
 "workshop": {
  "n": 27,
  "label": "Workshop",
  "covers": "Art, craft and making classes.",
  "activities": [],
  "events": 235,
  "eventsNoPhoto": 27
 },
 "talk": {
  "n": 28,
  "label": "Talk",
  "covers": "Talks, readings, book clubs, library classes and meetups.",
  "activities": [],
  "events": 196,
  "eventsNoPhoto": 21
 },
 "sports": {
  "n": 29,
  "label": "Sports game",
  "covers": "Pro and college games, tennis, ice skating sessions and other sport.",
  "activities": [],
  "events": 109,
  "eventsNoPhoto": 3
 },
 "tour": {
  "n": 30,
  "label": "Walking tour",
  "covers": "City walking tours.",
  "activities": [],
  "events": 61,
  "eventsNoPhoto": 8
 }
};
  const SCENE_TOTALS = {"records": 3484, "activities": 61, "events": 3423, "eventsNoPhoto": 663};
  if (typeof module !== 'undefined' && module.exports) module.exports = { SCENE_MAP, SCENE_TOTALS };
  else { root.SCENE_MAP = SCENE_MAP; root.SCENE_TOTALS = SCENE_TOTALS; }
})(typeof globalThis !== 'undefined' ? globalThis : this);
