"""Assign every San Francisco record to a card scene and write scene-map.js.

Run from the repo root:  python3 planning/design/scenes/assign.py

Activities (fixed_start false, or no dated sessions) get a scene by record id,
from ACTIVITY below. Events get a scene from their kind, genre, title and place
by the keyword rules in event_scene(). Events use their own photo when they
have one, so the event counts that matter most are the ones with no photo.
The rules are a first cut for the review page; the card renderer can reuse
them or replace them.

It needs planning/data/sf-collected-records.json, which the public repo leaves
out. Without that file it stops and keeps scene-map.js as it is.
"""
import json, re, pathlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
DATA = ROOT / 'planning' / 'data'
OUT = pathlib.Path(__file__).resolve().parent / 'scene-map.js'

# Order, short label and what each scene covers, as shown on the review page.
SCENES = [
    ('arcade', 'Arcade', 'Arcades and pinball. Kept from the onboarding sketch.'),
    ('cellar', 'Cellar bar', 'Wine, whisky and cocktail tastings, bars, mixers and other socials. Kept from the onboarding sketch.'),
    ('museum', 'Museum', 'Museums you can visit any open day.'),
    ('gallery', 'Gallery', 'Exhibitions, galleries, installations and murals.'),
    ('science', 'Science museum', 'Science museums and their night events.'),
    ('market', 'Farmers market', 'Weekly farmers markets.'),
    ('fair', 'Street fair', 'Holiday markets, night markets, street fairs and festivals.'),
    ('climbing', 'Climbing gym', 'Climbing and bouldering gyms.'),
    ('bathhouse', 'Bathhouse', 'Bathhouses, banyas and spa soaks.'),
    ('coast', 'Coast trail', 'Coastal trails, beaches and clifftop walks.'),
    ('redwoods', 'Forest and garden', 'Redwood forests, parks, gardens and nature walks.'),
    ('lights', 'Light show', 'Night light trails in gardens and the zoo.'),
    ('bowling', 'Bowling', 'Bowling alleys and bowling nights.'),
    ('minigolf', 'Mini golf', 'Mini golf.'),
    ('skating', 'Roller skating', 'Roller rinks and roller discos.'),
    ('jazz', 'Jazz', 'Jazz clubs, trios and quartets, jazz in bookshops.'),
    ('food', 'Food', 'Restaurants, oyster bars, cooking classes and food events.'),
    ('games', 'Games', 'Chess, board games, trivia and game nights.'),
    ('volunteer', 'Volunteering', 'Food bank shifts and other volunteering.'),
    ('run', 'Running', 'Run clubs, fun runs and track sessions.'),
    ('gig', 'Live band', 'Concerts and gigs by bands and singers.'),
    ('dj', 'Club night', 'DJ sets, club nights and dance parties.'),
    ('comedy', 'Comedy', 'Stand-up, improv, sketch, open mics and karaoke.'),
    ('film', 'Film', 'Film screenings.'),
    ('theater', 'Stage', 'Theatre, ballet, opera, orchestras and recitals.'),
    ('yoga', 'Yoga', 'Yoga, meditation, sound baths, breathwork and dance classes.'),
    ('workshop', 'Workshop', 'Art, craft and making classes.'),
    ('talk', 'Talk', 'Talks, readings, book clubs, library classes and meetups.'),
    ('sports', 'Sports game', 'Pro and college games, tennis, ice skating sessions and other sport.'),
    ('tour', 'Walking tour', 'City walking tours.'),
]

ACTIVITY = {
    'arcade': ['sf24'],
    'cellar': ['sf07'],
    'museum': ['sf25', 'sf1002', 'sf1003', 'sf1004', 'sf1006', 'sf1007', 'sf0999', 'sf2725'],
    'gallery': ['sf2718', 'sf2720', 'sf2721', 'sf2722', 'sf2723', 'sf2724', 'sf0987', 'sf0992', 'sf1001', 'sf1008'],
    'science': ['sf03', 'sf18', 'sf0998', 'sf1005'],
    'market': ['sf14', 'sf0112', 'sf0113', 'sf0114', 'sf0221', 'sf0223', 'sf0224'],
    'fair': ['sf13', 'sf30', 'sf0115', 'sf0116', 'sf0357', 'sf0388'],
    'climbing': ['sf26', 'sf0988', 'sf0995', 'sf0996', 'sf0997'],
    'bathhouse': ['sf20', 'sf27', 'sf28', 'sf0991'],
    'coast': ['sf22', 'sf23'],
    'redwoods': ['sf21'],
    'lights': ['sf12', 'sf0993'],
    'bowling': ['sf19', 'sf0994'],
    'minigolf': ['sf1000'],
    'skating': ['sf2719'],
    'jazz': ['sf0989', 'sf0990'],
    'food': ['sf29'],
    'games': ['sf16'],
    'volunteer': ['sf17'],
    'run': ['sf0222'],
}


def is_event(r):
    t = r['time']
    return bool(t.get('fixed_start') and t.get('sessions'))


def has(t,*ws): return any(re.search(w,t) for w in ws)
def event_scene(r):
    k=r['kind']; g=(r.get('genre') or '').lower(); t=(r['title']+' | '+(r['place_name'] or '')).lower(); tt=r['title'].lower()
    p=(r['place_name'] or '').lower()
    if k=='Film' or has(g,'film'): return 'film'
    if k=='Live shows':
        if has(g,'comed','improv','stand-up','sketch') or has(t,'comed','improv','stand-up','punch line','cobb','laugh','roast'): return 'comedy'
        if has(t,'b2b','rave\\b','\\bdj'): return 'dj'
        if has(t,'karaoke','open mic'): return 'comedy'
        if has(g,'jazz') or has(t,'jazz','quartet','quintet','trio\\b','tipple','bird and beckett','black cat','keys jazz','big band','swing'): return 'jazz'
        if has(g,'orchestr','classical','ballet','musical','theat','play','dance','string','opera','recital','burlesque','storytelling','talk','podcast','variety','game show') or has(t,'symphony','davies','opera','theat','curran','orpheum','herbst','nutcracker','ballet','chorus','choir','orchestra','philharmon','cello','violin','piano','recital','musical','christmas carol','podcast','reading'): return 'theater'
        if has(g,'house','techno','edm','disco','dub','electro','bass','dance','club','hiphop','hip hop','reggaeton','drum','trance') or has(t,'\\bdj','dna lounge','1015 folsom','audio','public works','endup','monarch','halcyon','temple','great northern','midway','f8','phonobar','madarae','rave','b2b','all night','extended set'): return 'dj'
        # Most live shows have no genre, so the title, place and description decide before the live band default:
        # comedy (SF Sketchfest shows, stand-up, improv, sketch), then a show with a live band, then club nights,
        # then stage shows (theatre companies, plays, drag, cabaret, burlesque, magic, poetry, lion dancing).
        d=(r.get('description') or '').lower()
        if has(g,'stand up','standup') or has(t,'sketchfest','standup','sketch','the mab\\b') or has(d,'sketchfest','comed','stand-up','standup','improv comedy','sketch comedy','sketch show'): return 'comedy'
        if has(d,'live band'): return 'gig'
        if has(d,'is a club party','with djs','djs play\\b','two djs','\\d+ djs','b2b','bass.music','\\bidm\\b'): return 'dj'
        if has(g,'drag','cabaret','magic','revue','stunt','poetry','circus') or has(t,'neo-futurist','z space','steindler','the marsh','oasis','playhouse','\\bstage\\b','cabaret','burlesque','drag\\b','circus','clown') or has(d,'theatre company','theater company','short plays','new play','one-act','\\bthe play\\b','cabaret','burlesque','\\bdrag\\b','magician','magic show','impossible magic','circus','clown','performance art','spoken word','poetry','lion danc','solo show','one-man','one-woman','one-person','dance show','dance performance','a cappella','\\bpoet\\b','\\bopera\\b'): return 'theater'
        return 'gig'
    if k=='Social and games':
        if has(t,'roller','skate','8 wheels'): return 'skating'
        if has(t,'karaoke','open mic'): return 'comedy'
        if has(t,'bowl'): return 'bowling'
        if has(t,'trivia','board game','chess','game night','games','d&d','dungeons','bingo','puzzle','mahjong','quiz','arcade','pinball','scrabble','go club'): return 'games'
        if has(t,'\\bdj','dance','party','disco','club','nye','new year','salsa','latin','hip hop','house','techno','rave','swing','bachata','soundtrack','kilowatt','valencia room','audio','power exchange','after','reggaeton','sessions','vinyl'): return 'dj'
        return 'cellar'
    if k=='Arts and culture':
        if has(t,'tour','walk'): return 'tour'
        if has(t,'museum','gallery','exhibit','art opening','opening reception','\\bart\\b','mural','biennial','installation'): return 'gallery'
        if has(t,'festival','parade','fair','market','celebration','lunar','new year'): return 'fair'
        if has(t,'glass','workshop','class','craft','print','make','paint','draw'): return 'workshop'
        return 'talk'
    if k=='Learning and making':
        if has(t,'talk','lecture','meetup','language','writing','book','author','reading','esl','english','sign language','conversation','tech','ai\\b','history','genealog','citizenship','tax','career','resume','computer','internet','research','club','discussion','story'): return 'talk'
        return 'workshop'
    if k=='Exercise and sport':
        if has(t,'roller','skate'): return 'skating'
        if has(t,'run\\b','runs\\b','running','run club','track','marathon','5k','10k','fun run','jog'): return 'run'
        if has(t,'yoga','pilates','salsa','samba','bachata','pop jam','stretch','tai chi','qigong','barre','dance','fitness','senior','zumba','fit\\b','bootcamp','fitness court','workout'): return 'yoga'
        if has(t,'climb','boulder'): return 'climbing'
        return 'sports'
    if k=='Food and drink':
        if has(t,'whisk','wine','cocktail','gin\\b','beer','sake','tasting','mixology','spirits','bar crawl','brew','distill','pub'): return 'cellar'
        if has(t,'market','pop-up','pop-ups','bazaar','night market'): return 'fair'
        return 'food'
    if k=='Wellbeing':
        if has(t,'banya','bathhouse','spa\\b','sauna','soak'): return 'bathhouse'
        return 'yoga'
    if k=='Outdoors':
        if has(t,'hike','trail','beach','coast','ocean','lands end','headlands','bridge'): return 'coast'
        if has(t,'garden','plant','park','tree','forest','bird','nature','presidio','campfire','redwood'): return 'redwoods'
        return 'tour'
    if k=='Volunteering': return 'volunteer'
    return '??'


def main():
    if not (DATA / 'sf-collected-records.json').exists():
        raise SystemExit('planning/data/sf-collected-records.json is not in this clone. scene-map.js stays as it is.')
    recs = []
    for f in ('sf-records.json', 'sf-collected-records.json'):
        recs += json.loads((DATA / f).read_text())['records']
    by_id = {i: k for k, ids in ACTIVITY.items() for i in ids}
    out = {k: {'n': n + 1, 'label': label, 'covers': covers, 'activities': [],
               'events': 0, 'eventsNoPhoto': 0}
           for n, (k, label, covers) in enumerate(SCENES)}
    loose = []
    for r in recs:
        if r['id'] in by_id:
            out[by_id[r['id']]]['activities'].append(r['id'])
            continue
        if not is_event(r):
            loose.append(r['id'])
            continue
        o = out[event_scene(r)]
        o['events'] += 1
        if not r.get('photo'):
            o['eventsNoPhoto'] += 1
    if loose:
        raise SystemExit(f'activities with no scene: {loose}')
    total_act = sum(len(v['activities']) for v in out.values())
    total_ev = sum(v['events'] for v in out.values())
    meta = {'records': len(recs), 'activities': total_act, 'events': total_ev,
            'eventsNoPhoto': sum(v['eventsNoPhoto'] for v in out.values())}
    js = ('// Written by assign.py. Scene key to label, what it covers, the activity ids\n'
          '// that use it, and how many events the keyword rules send to it.\n'
          '(function (root) {\n'
          f'  const SCENE_MAP = {json.dumps(out, indent=1)};\n'
          f'  const SCENE_TOTALS = {json.dumps(meta)};\n'
          "  if (typeof module !== 'undefined' && module.exports) module.exports = { SCENE_MAP, SCENE_TOTALS };\n"
          '  else { root.SCENE_MAP = SCENE_MAP; root.SCENE_TOTALS = SCENE_TOTALS; }\n'
          "})(typeof globalThis !== 'undefined' ? globalThis : this);\n")
    OUT.write_text(js)
    print(meta)
    for k, v in out.items():
        print(f"{v['n']:2} {k:10} activities={len(v['activities']):2} events={v['events']:4} no photo={v['eventsNoPhoto']:3}")


if __name__ == '__main__':
    main()
