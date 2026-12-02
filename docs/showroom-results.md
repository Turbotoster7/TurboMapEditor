# Buildings showroom: results in game (02.12)

Every building blueprint in the game (`data/buildings.csv`, `plans/showroom.py`) in rows on the
dry lake by the R18 lake road, one mod a batch, tested alone (the village off).

| test | types | size | result |
|---|---|---|---|
| 01 | 48 | 50 MB | works |
| 02 | 59 | 82 MB | crash (c0000005 at NFS14.exe+0x579582, no GPU timeout) - halved: 02a (nr 1-30, the pier's ferris wheel, LodGroups/Building_DZ3), 02b (nr 31-59) |
| 02a | 30 | 55 MB | works (nr 1-30 of 02: the ferris wheel and its lod group are fine) |
| 02b | 29 | 35 MB | works (nr 31-59) - so 02 crashed on its size alone: 82 MB in one sublevel is too much, 55 MB (02a) is not |
| 03 | 59 | 48 MB | works (3 lod groups and 2 sound chunks brought: not a problem) |
| 04 | 42 | 33 MB | works |
| 05 | 42 | 41 MB | works (the R25 gas station parts are in R18_SL3/SL5 too: fine) |
| 06 | 2 | 15 MB | works (the winery plot and the 290 x 230 m hotel) |
| 07 | 5 | 15 MB | works; the R09 plot's grass ground (58 x 204 m) is drivable: ready-made ground to lay down |
| 08 | 2 | 10 MB | works (hacienda plot 1, the R09 plot 3 base; its ramp drivable) |
| 09 | 4 | 15 MB | works, good to drive on (the seaside market plot, the winery pavement and plot 2) |
| 10 | 10 | 23 MB | works, good (the seaside gas station plot, 3-storey buildings, the R09 parking lot) |
| 11 | 13 | 25 MB | works, good (R18 broken bridge, Last Stallion bridge, hacienda buildings, plot corners); a bridge alone is "buggy": the car sinks into the deck and slides - its collision is the structure's rough hull, the game drives over bridges on a road part laid on the deck. Use a bridge with a road piece on top. (The broken bridge stands once in the game, in R11_SL1, scaled 1.5; Last Stallion's bridge nowhere one by one.) |
| 12 | 24 | 33 MB | freeze + crash, c0000005 at NFS14.exe+0x579582 - the same place as 02, though smaller than 03 in every count (textures 38 MB, meshes, variations, physics): an asset or a pair, not the size. Halved: 12a (nr 1-12: the waterfall building and its ramp, wood deck, garden walls, jump tiles), 12b (nr 13-24: the pier's roller coaster, lagoon sidewalk, Eastwood house, 3-storey building 03, winery floor and platform) |
| 12a | 12 | 14 MB | crash. No count explains it (`RoadTool totals`: 03 has more parts, bodies, nested objects and works); "destructible without physics" and "10+ nested parts" are in working tests too. Halved: 12a1 (nr 1-6), 12a2 (nr 7-12) |
| 12a1 | 6 | 7 MB | works (nr 1-6) |
| 12p1 | 2 | 8 MB | crash: the wood deck (nr 7) + the waterfall building (nr 8) |
| 12s7 | 1 | 2 MB | works (the wood deck) |
| 12s8 | 1 | 6 MB | CRASH: BLDN_08_GD_FallWaterBldg_01_V2 (R08, a composite mesh, 10 materials, 21 textures, placed once in R08_SL5) - on the blocklist (data/blocklist.txt) |
| 12p2 | 2 | 1.5 MB | works (stairs rail, corner garden wall) |
| 12p3 | 2 | 1.3 MB | works (supports, winery bridge) |
| 12b | 12 | 23 MB | works (the roller coaster, lagoon sidewalk, Eastwood house, 3-storey building 03, winery floor and platform, plot tiles and asphalt) |
| 13 | 17 | 52 MB | works (hacienda plot 3, lagoon foundation, plot asphalt and stones, the waterfall building's decals) |

## Outcome

Of 375 building blueprints: 45 small parts left out, 3 too big for the lake (the pier base, a tunnel
inside, a lagoon sidewalk), 326 tested in game: 325 work, one crashes the game
(BLDN_08_GD_FallWaterBldg_01_V2, blocklisted). Test 02 as a whole crashed with the same address
while both its halves work: keep one sublevel's new data well under ~80 MB (55 MB works).
Plots with ground (the R09 grass, hacienda plots, the market and winery plots) are drivable; a bridge
alone is not (lay a road part on its deck).
