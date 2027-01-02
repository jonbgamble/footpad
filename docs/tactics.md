# Tactical layer

Jobs play out on small maps, usually on the scale of 80 to 200m per side. Simpler procedurally generated jobs often boil down to getting a squad of 2-4 footpads from one side of the map to the other safely in some fashion. Patrolling enemies, traps, and other environmental factors do their best to get in the way.

## Turns and maneuvers

Tactical jobs consist of alternating player and environment turns until an end condition happens. A player turn consists of zero or more batches of actions, where batches are called "maneuvers" in game (and those terms are used interchangeably here). During a batch, players collaboratively plan actions within their footpads' remaining action budgets. The party commits each batch atomically, the game server resolves the actions within, and client browsers render those outcomes with purty animations. Players may then execute another batch based on the resulting game state or simply end the turn.

Maneuver submissions are party-wide synchronization boundaries. Individual footpads may choose to skip a maneuver, reserving their AP pending its outcome. But maneuver boundaries isolate the actions within and those boundaries are shared by all players in the group. Player A cannot batch independently from Player B. Green lighting a maneuver is a party wide decision.

A complete player turn consists of zero or more of these maneuvers and is followed by a complete environment turn. There are interrupt mechanics, where a turn may be interrupted by some trigger and grant actions to the passive side (riposte, etc), but otherwise all players act in their turn and the entire environment responds in theirs. Outcomes of an environment turn are revealed to the player as a single contiguous playback sequence. Maneuver/batch sequencing are multiplayer mechanics and make little sense for the environment.

### Example multiplayer turn

1. Minstrel begins playing "distract guards"
2. Renegade activates "shield allies"
3. Both travel towards the Guard and take a swing.
4. **Everyone clicks Execute Maneuver** [actions play out, guard ripostes, minstrel takes damage]
5. Minstrel consumes health potion as their last action
6. **Everyone clicks End Turn**

IMPORTANT - We will likely need a limit on the amount of AP a player who has not acted can be allowed to lag
behind the one who has spent the most. We don't want a game where you can park your three archers, then send a fast runner to spot in a first maneuver, then murder the guard with 3 footpads using full AP bars if the spotter turns up a guard...

This limit may actually turn out to be 0, so "move it or lose it" in the multiplayer planning phase. But it's also likely we'll find a sweet spot like players may lag up to 2 AP behind the AP leader.

### Parallel playback

The shard resolves both player maneuvers and environment turns **sequentially** so state mutation, line-of-sight detection, and interrupt truncation stay deterministic. On the client, playback trades strict turn order for pace and readability:

- Consecutive `move` steps are grouped into per-actor lanes and played **simultaneously**.
- Each lane finishes inside a shared time slice scaled by `actorApSpent / maxApSpent` for that batch (so lighter moves finish proportionally earlier rather than waiting in sequence or stretching unnaturally).
- `ability` and `interrupt` steps act as **barriers**: pending parallel moves complete first, abilities play sequentially so targets and damage stay readable, and interrupts halt playback immediately.

In multiplayer this fits because maneuver join points already synchronize the party. Single player defaults to the same model, though if playtesting shows it's more fun to act with each footpad to completion in sequence, we can split it.

## Stealth and visibility

Map terrain visibility

## Collaboration

The group will choose actions collaboratively using a form of the single player interface augmented with suggestion, map pings, chat. The "suggestion" mechanism lets you propose an action for another player's footpad (to synergize with your own). After missions (on a hypothetical public hosted service), players may grade each other on the "pleasant scale" - hopefully to identify bad actors but also to provide people who "quarterback" excessively (and to the detriment of others) a gentle nudge to stop being a knowitall.

## Maps, Encounters & Patrols

- **Maps vs. Encounters:** Physical maps are reusable geometry (terrain, bounds, props) with no embedded gameplay data. Encounters layer zones, extra props, objectives, enemy pods, and patrol graphs on top of a map reference so one map can host multiple jobs without duplicating maps.
- **Actors vs. Pods:** An _actor_ is any individual entity that participates in turns or simulation (a footpad, guard, escorted NPC, drifting cloud, hazard). A _pod_ is a grouping of actors (size 1..N) that coordinate as a unit—sharing a patrol graph/target, activating together, and able to split or merge mid-mission.
- **Patrol Graphs:** Each pod owns an optional directed waypoint graph and navigates it together while unalerted. Outgoing edge weights are summed at each node for traversal probability, defaulting to `1` when omitted. Waypoint graphs aren't limited to enemy units (any moving environment actor can reuse them), and edges may become conditional (filtered by predicates resolved by key/tag before summing weights).

See the shared encounter definitions in the `lib` package, patrol planning in the `shard` package, and the corresponding authoring modes in `editor`.
