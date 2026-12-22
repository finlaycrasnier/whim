# San Francisco sources for activities and events

Researched on 29 November 2026. Five research agents listed sources by category and tested them with one or two plain requests each. Ten of the strongest were tested a second time. Nothing was logged in to, and no bot check was worked around.

How to read the "Access" column:
- **Open**: answers a plain request with data. No key.
- **Key**: free, but needs a key we have not requested yet.
- **Markup**: the page carries machine-readable event data.
- **Page**: a plain page. An AI model must read it.
- **Browser**: the page loads its content by script, so a plain request sees nothing.
- **Blocked**: refuses automated readers.
- **Paid**: costs money.

"Re-tested" means the main session repeated the test and got the same result. Volumes are counts read from the source on the day, with no adjustment for duplicates.

## 1. Standing places and outdoor activities

| Source | Covers | Access | Volume | Re-tested |
|---|---|---|---|---|
| City open data: Recreation and Parks facilities (`ib5c-xgwu` on data.sf.gov) | Courts, play areas, pools, dog areas, skateparks, golf, picnic areas, gardens, with map location | Open | 2,687 | Yes |
| City open data: Recreation and Parks properties (`gtr9-ntp6`) | Every city park, with outline and size | Open | 255 | |
| City open data: public plazas, POPOS (`65ik-7wqd`) | Privately owned public spaces, with hours, seating and a description | Open | 81 | Yes |
| City open data: Civic Art Collection (`r7bn-7v9c`) | Public artworks with artist and location | Open | 1,038 | Yes |
| City open data: murals (`wg8w-68vc`), landmarks (`rzic-39gi`) | Murals, listed buildings | Open | 70 and 394 | |
| National Park Service API | Places, things to do, alerts and visitor centres for Golden Gate, Muir Woods and the Presidio. Photos with credits, fees, seasons | Key | About 480 places, 32 things to do | Rate-limited on the test key |
| OpenStreetMap | Parks, viewpoints, beaches, museums, galleries, cinemas, theatres, courts, libraries and more | Open | About 5,800 without food and drink. 4,557 places carry opening hours | Yes (counted) |
| Overture Maps, Foursquare open places | Every business and venue, with category and website | Open (data download) | Not counted | |
| Wikidata and Wikimedia Commons | Notable places, and photos under open licences | Open | 71 parks in Wikidata, thousands of photos | |
| Presidio Trust (presidio.gov) | Presidio places and trails | Markup | Not counted | |
| East Bay parks, Midpeninsula open space, Marin parks, California State Parks | Day-trip parks and trails | Page, or map data not yet located | Not counted | |
| AllTrails, Atlas Obscura | Trails, unusual places | Blocked | | |
| Google Places, Yelp, Tripadvisor | Rich place data | Paid, and their terms forbid storing the data | | |

Conditions data, for the filters: National Weather Service (open), NOAA tides (open), sunrise and sunset times (open), Bay Wheels bike stations (open, 661 stations), AirNow air quality (key).

Gaps: no city-wide set of stairways, viewpoints or walking routes. Most park facilities have no hours, photo or description. No feed for kayak hire, public golf or beach conditions.

## 2. Film

| Source | Covers | Access | Volume | Re-tested |
|---|---|---|---|---|
| Alamo Drafthouse schedule (`drafthouse.com/s/mother/v2/schedule/market/sf`) | Every screening at the New Mission | Open | 157 screenings at the San Francisco cinema, 70 films | Yes |
| Roxie, 4-Star, Vogue, Balboa, Presidio Theatre, Landmark | Their own screenings | Page | Dozens a week each | |
| Fandango city page | Cinemas in the city | Page. The markup does not list screenings | | Yes (no screenings in the markup) |
| AMC | AMC cinemas | Blocked | | |
| TMDB | Film posters and plots. No screening times | Key | | |
| Gracenote, MovieGlu, Google showtimes through a search API | Screening times for every cinema | Paid | | |

Gap: screening times for all cinemas in one place exist only in paid feeds.

## 3. Shows, music, comedy and sport

| Source | Covers | Access | Volume | Re-tested |
|---|---|---|---|---|
| Ticketmaster Discovery API | Ticketmaster and Live Nation venues | Key (5,000 calls a day) | Large | |
| MLB schedule API | Giants games | Open | 81 home games a season | |
| ESPN schedule pages | Warriors, 49ers, Valkyries | Open (unofficial) | 82 Warriors games listed | |
| 19hz.info | Electronic and club nights across the Bay Area | Page | About 950 rows | Yes |
| The List (foopee.com) | Punk and indie shows | Page | Hundreds of shows | Page loads, format not yet read |
| JamBase, SeatGeek | Live music, tickets | Key | Large | |
| Venue sites: The Independent, The Chapel, Great American Music Hall, Bottom of the Hill, SF Opera, SF Ballet | Their own calendars | Page | One venue each | |
| SF Symphony | Classical concerts | Browser | Hundreds a year | |
| Rickshaw Stop, SFJAZZ, SF Classical Voice, Cobb's | Venues and the classical calendar | Blocked | | |
| Bandsintown, Songkick | Concerts | Restricted to artists and partners | | |

Gaps: theatre companies, drag, karaoke, trivia and college sport were not checked or have no feed.

## 4. Classes, fitness, hobbies and volunteering

| Source | Covers | Access | Volume | Re-tested |
|---|---|---|---|---|
| Luma city feed (`api.lu.ma/discover/get-paginated-events`, place id from lu.ma/sf) | Meetups, talks, workshops, socials | Open (undocumented) | 64 listed, 53 in San Francisco | Yes |
| Eventbrite city and category pages | Classes, workshops and every ticketed small event | Markup | 36 events a page, thousands in total | Yes |
| Meetup find page | Groups and their events | Markup (12 events on the first page), the rest by script | Thousands | |
| Mindbody API | Studio class timetables | Key, and each studio must opt in | Large | |
| Viator, GetYourGuide | Tours and paid experiences | Key (partner programme) | Hundreds | |
| Library events (sfpl.org/events) | Free talks, classes and children's events | Page. No feed found | Large | |
| Recreation and Parks classes (ActiveNet) | City classes and drop-in sessions | Browser | Large | |
| Climbing gyms, yoga and dance studios | Class timetables on booking systems (Rock Gym Pro, Bookee, Momence) | Browser | Not counted | |
| Volunteering: VolunteerMatch, HandsOn Bay Area | Volunteer shifts | Browser or page | Hundreds | |
| ClassPass, Noisebridge | Fitness classes, makerspace events | Blocked | | |
| Sports leagues, run clubs, trivia nights, board-game cafes | | Not checked, no feed found | | |

Gap: studio timetables. No studio tested gave its timetable as plain data.

## 5. Local calendars, museums, talks, markets and civic events

| Source | Covers | Access | Volume | Re-tested |
|---|---|---|---|---|
| Funcheap SF (`sf.funcheap.com/wp-json/wp/v2/posts`) | Free and cheap events across the Bay Area | Open. The date sits in the title | 847 posts since 1 November | Yes |
| Fort Mason Center (`fortmason.org/wp-json/tribe/events/v1/events`) | Arts centre events, with a calendar feed | Open | 1,605 upcoming, many repeating | Yes |
| City open data: street closures for events (`v9cz-kk5i`) | Street fairs, races and parades, weeks ahead | Open | 122 upcoming | Yes |
| sf.gov events API | City meetings and civic events | Open | 159 upcoming | |
| UCSF calendar (`calendar.ucsf.edu/api/2/events`) | Public talks and campus events | Open | 143 in the next 30 days | Yes |
| UC Berkeley, Stanford calendars | Talks, outside the city | Open | 1,591 and 18 | |
| JCCSF | Talks and classes | Open | 41 | |
| City open data: entertainment permits (`86e8-rfem`, `76g9-59eq`) | Licensed venues. A list of places to crawl, with no events | Open | 738 permits, 346 venues | |
| Ferry Building events | Market events | Markup | 7 | |
| SFMOMA, Cal Academy, MoAD, Walt Disney Family Museum, Long Now, City Arts and Lectures, City Lights | Their own calendars | Page | Tens each | |
| SFArts, KQED Do List, SF Station calendar, Presidio events | Arts and city calendars | Browser | Not counted | |
| DoTheBay, SF Travel, de Young and Legion of Honor, Exploratorium, Commonwealth Club, Mechanics' Institute, Green Apple, Booksmith, Book Passage, Litquake, Hoodline | Large calendars, museums, talks, bookshops | Blocked | | |
| News feeds: SF Standard, SFist, 48 Hills, Mission Local, Secret SF, Bold Italic, Eater SF | Articles that mention events | Open feeds, but articles | | |
| Instagram, Reddit | Events that appear nowhere else | Blocked to logged-out readers | | |

## 6. Sources that span every category

| Source | Gives | Access | Price as read |
|---|---|---|---|
| Google's events results through a search API (SerpApi) | Google's own events panel, about 10 a page | Paid | $25 for 1,000 searches |
| Paid scrapers on Apify for Eventbrite, Meetup and Luma | Events from closed platforms | Paid | $0.67 to $5 per 1,000 events |
| PredictHQ | A combined events feed | Paid, price not public | |
| Web Data Commons | Every site that publishes event markup, from a yearly crawl. Useful for finding sites, too old for dates | Open | |

## What other companies did
- DoStuff (the company behind DoTheBay) wrote a scraper per venue, and added editors and checked user submissions.
- Songkick combined about 100 sources: ticket sellers, local listings and its own users.
- No company's write-up claims complete coverage of a city.

## Not checked
Theatre companies, gallery openings, Sunday Streets, consulates and cultural institutes, newsletters, day-trip park data portals, most ticketing platforms (AXS, Dice, Tixr, Etix), and the terms of use of each source.
