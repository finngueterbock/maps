# How routes are chosen

Every street segment gets two numbers when the data is built:

- **its time**: how long it takes to ride, from its length, its kind, the climb, the surface, and the junctions and crossings along it;
- **its cost**: its time, made bigger by how much that kind of street puts you off, plus extra for things you'd rather avoid.

The router on the phone finds the way with the lowest total cost (an A\* search over the street network, with a cost for each turn too). The fastest option uses the time alone, and the shortest the distance. "Another way" options make the streets already used a little dearer each time and search again, so they go a genuinely different way. Each short piece of one (up to 15% of the trip, 1.5 km at most) still has to be the best way between its own two ends, so it can't leave a good cycle route for the main road beside it just to be different.

All the numbers come from [`taste.json`](../taste.json). The ones in this repo started as one rider's settings, worked out from a few hundred of their rides in London: someone on a fixed-gear bike who'd go a few minutes out of their way for quiet streets and proper bike lanes, and would rather not be on main roads with buses. Change them to suit you, then run the Release workflow (the costs are worked out when the data is built).

## Times

### `speeds_kmh`

Your average riding speed on each kind of way, moving, in km/h. Kinds of OpenStreetMap `highway`:

| Key | Covers |
|---|---|
| `cycle path` | `cycleway` |
| `path` | `path`, `bridleway`, `track` |
| `foot` | `footway`, `pedestrian` where cycling is allowed |
| `steps` | `steps` (you carry the bike: kept at 2.5 km/h whatever this says) |
| `service` | `service` (alleys, car parks, driveways) |
| `quiet` | `residential`, `living_street`, `unclassified` |
| `tertiary` | `tertiary` |
| `main` | `primary`, `secondary`, `trunk` |
| `main with lane` | a main road with a painted lane or a track alongside |

Speeds are kept between 12 and 25 km/h. Rough or unpaved surfaces add a little time, and where you have to get off and walk (a footway with no cycling, or the wrong way along a one-way street that doesn't allow it) the time is about walking pace plus a few seconds to get off and on.

### `climb_s_per_m`

Seconds added for each metre climbed. Heights come from the [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (about 30 to 40 m detail), sampled along each street; bridges and tunnels are kept level.

### `turn_s`, `start_s`

Seconds lost turning left and right (in a country that drives on the left, right turns cross the traffic and take longer; for a city with `drives_on` set to `right` the two are swapped for you), and seconds lost setting off and arriving.

### `light_wait_s`

Average seconds waiting at traffic lights: `junction` for lights at a junction of roads, `crossing` for a pedestrian crossing with lights, plus `extra` for either.

### `time_of_day`

Your times compared with the plan at each time of day: above 1 means slower than the plan (rush hour), below 1 faster (an empty evening). The phone's clock picks the band: morning 6 to 10, day 10 to 16, rush hour 16 to 20, evening 20 to 24, night 0 to 6. This changes the times shown, not which way is chosen.

### `ebike`

For hire e-bikes: times are multiplied by `time_factor`, less `climb_s_per_m` for each metre climbed (the motor does the hills).

## Costs: the dials

Each dial is how much a kind of street puts you off, as a share of its time. A street that takes 60 seconds with a dial of 0.5 costs 90: you'd ride 30 seconds further to avoid it.

| Dial | Applies to | Taste here |
|---|---|---|
| `main` | main roads (`primary`, `secondary`, `trunk`), scaled up and down by how busy they are (see `traffic_per_day`) | 0.7: strongly avoided |
| `bus` | multiplies `main` on a road with a bus lane | 0.61 |
| `lane` | multiplies `main` on a road with a painted bike lane | 0.62 |
| `track` | replaces `main` on a road with a separate bike track (as a share of `main`) | 0.14 |
| `minor` | `tertiary` roads, by how busy (halved with a lane) | 0.16 |
| `quiet` | residential and other quiet streets (service roads get 0.15 more) | 0.09 |
| `lcn` | taken off any street on a signed cycle route | 0.09 |
| `off` | taken off the time of streets on an `official_routes` route (see [regions.md](regions.md#official_routes)) | 0.1 |
| `turn` | seconds a turn feels like on top of its time (turns across the traffic 1.2 times as much) | 11.5: a few fewer turns is worth a little time |

Paths and footways where you can ride cost 0.15. Unpaved surfaces add 0.5. Where you have to walk the bike costs 1 (twice the time). No street costs less than 0.3 of its time.


### `dislikes`

Extra cost in seconds, per metre of street (per metre climbed for `climb_s_per_m`):

| Key | For |
|---|---|
| `climb_s_per_m` | climbing, on top of the time it takes |
| `gravel` | gravel, dirt and other unpaved surfaces |
| `canal` | towpaths (narrow, shared, slow) |
| `unlit_after_dark` | unlit streets and paths, after sunset |
| `unlit_park_after_dark` | unlit paths through parks, after sunset, on top of the one above |

"After dark" is worked out on the phone from the sun's position, or set by hand in Settings (Lit streets: Auto, Always, Never).

### `traffic_per_day`

Motor vehicles a day on each kind of road. Main roads and tertiary roads cost more the busier they are (by the square root of their traffic compared with a typical one), and busy roads (over 7,000 a day) show as "busy" in a route's breakdown. The numbers here are the medians of London's traffic counts for each kind of road, which is a fair guess for most big European cities. A one-way street with under 5,000 a day counts as quiet enough to ride the wrong way along, when that setting is on.

## In the app

The settings on the phone pick between the costs that were built:

- **Bike, E-bike, Walk.** Walking has its own costs (about 4.9 km/h, waits at crossings, a little extra for main roads and steps, and for unlit paths after dark) that don't use `taste.json`.
- **Usual, New streets, Scenic.** *New streets* and *Scenic* lean towards streets you haven't ridden and towards parks, as far as the extra minutes you allow (set in the same menu).
- **Hills: Avoid** adds 10 seconds a metre of climb (5 walking).
- **Ignore quiet one-ways** lets routes go the wrong way along quiet one-way streets, a little slower than the right way.

## Working out your own numbers

The simplest way is to change one thing at a time, build, and see whether the routes look more like the way you'd go. The [development guide](development.md) shows how to try routes in a browser on your computer, which is much quicker than a release.

A more thorough way, if you record your rides: compare the times the app planned with the times you took (the app keeps both), by kind of street. The speeds and waits here came from doing just that.

## Learning from rides

`taste.json` is where everyone starts. From there the app learns on the phone. After each ride it matches the recording to the streets and compares them with the way it would have said.

- **Streets.** The ones you took get a little cheaper, the ones it said and you passed over a little dearer. One ride moves a street slightly and a habit moves it a lot, from about 0.4 to 2.5 times its cost. On busy roads with no lane, habit counts for less.
- **Kinds of road.** If you use more bike lanes than it expected, say, all bike lanes get slightly cheaper, so it carries over to places you haven't been. There are eight: main roads with and without a lane, medium roads, quiet streets, paths, lanes and signed routes, parks, and climbing. The rate is slow and the shift is limited.
- **Speed.** Times are scaled by how fast you go, separately for a bike, an e-bike and walking.
- **Ratings.** "Spot on" and "Not my way" count for or against the streets on that route. "Too busy", "Hills" and "Fiddly turns" nudge the taste behind them.

People ride differently for different reasons, so not every ride counts. If you picked the fastest or shortest, or asked for quiet, new streets or parks, the ride only teaches speed. A ride recorded without a route counts for half. **Just this once** on the card after a ride takes that lesson back. The fastest and shortest options are never changed by any of it.

How well it works: replaying 229 real rides in London in order, and scoring how much of each one "Best for you" got right before learning from it, it went from 46% to 54%. Starting with tastes made up to be wrong for that rider, it went from 35% to 50%. People often go different ways on the same trip, so nothing gets near 100%.

It's all in `web/learn.js` and `learnFrom()` in `web/offline.js`. Settings, **Learns from your rides**, shows what it's learned, turns it off or starts it again. Streets are remembered by where they are, so new map data doesn't lose it.
