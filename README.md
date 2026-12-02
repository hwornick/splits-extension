# splits-extension

A Chrome extension that adds a matchup score directly into Yahoo Fantasy Baseball's player tables, blending platoon splits, park factors, starter/bullpen quality, and weather into one grade.

![Edge column and tooltip breakdown](screenshot.png)

*Screenshot is from an earlier build. Since then, the model has added: PA-weighted blending of the opposing bullpen (not just the starter), park factors specific to the batter's side (same park can play very differently for lefties vs. righties), and an F grade for the worst matchups.*

## What it does

- Computes a damped multiplicative Edge score (`talent × park × pitcher × weather`) for every batter on a Yahoo Fantasy Baseball matchup or players page
- Projects each batter's performance against the listed starter's hand, regressing observed platoon splits toward league-typical splits by sample size
- Blends the opposing starter and bullpen by expected plate-appearance share, so a bad starter backed by a great bullpen (or vice versa) scores correctly
- Adjusts park factors by batter side and backs out each pitcher's own home-park bias from his rate stats before applying today's park
- Pulls in live weather (temperature, wind, humidity) at the game's venue and scores it against that park's seasonal baseline
- Shows a full breakdown in a hover tooltip — splits, park indexes, pitcher/bullpen rates, weather — so every grade is explainable
- Degrades gracefully: any missing input (no starter listed, a fetch failure, a new player) scores as neutral rather than wrong

## Data sources

MLB Stats API, Baseball Savant (park factors, expected stats), and Open-Meteo (forecast + historical weather).

## Development

`tools/calibrate.mjs` is a standalone calibration harness — run `node tools/calibrate.mjs` to sanity-check the scoring model against fixtures, a null-input sweep, and a Monte Carlo grade distribution.
