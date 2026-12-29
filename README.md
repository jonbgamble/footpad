# NOTHING TO SEE HERE

If you stumbled here somehow looking for something playable, I'm not there yet.

This project has barely emerged from proof of concept and is still in the engine creation stage. Although I'd love someone volunteer to contribute art or 3d models, I'm not expecting contributors anytime soon. So this public Github repo is mostly a free backup service for me.

Do check back in nine months!

## Footpad - Game concept

Footpad is a browwer-based, open source, fantasy tactics game with character progression inspired by tactical strategy titles like XCOM, Invisible Inc, and Cyber Knights Flashpoint. You control one or more merry misfits who... straddle the boundaries of legality. But in this game's lore, the "law" is decided and enforced by corrupt feudal lords and their baddie friends. So the main game loop has you doing jobs for a variety of NPC contacts with different agendas. As we're a family friendly shop, most of these jobs are "good-adjacent" in that you will not be straight up murdering innocents. That said, law-breaking is a persistent theme and focus - Robin Hood had to steal from the rich to give to the poor. A typical job could be to hijack a Duke's convoy on the open road and steal their riches on behalf of an aggrieved peasant who has suffered by the Duke's hand. If said guards happen to catch a dagger in the throat, well.. Isn't it on them for choosing to be an NPC in a video game about killing guards? Bad life choices lead to bad results.

## Architecture

The eventual goal for Footpad is multiplayer and single player, both through a web browser or a webkit/chromium app shell on non-web platforms. A public, official monolith (golang) app server handles accounts, sensitive player data, player shard assignment, and inter-shard coordination. The next backend layer is one or more shards which are regional gameplay servers. The gameplay servers are node typescript apps that track mission state & outcomes, player communication, and safehouse outcomes for some number of connected players. A shard maintains a persistent websocket connection to the monolith, and a persistent connection to every player assigned to that shard. During development, we can ignore most aspects of the golang monolith and multi-sharding. Choose node for the game server so it maps cleanly to a web worker variant which runs in the player's browser (for single player).

## Gameplay loops

Gameplay is split between home base (strategic layer) and jobs (tactical). Jobs play out on small maps, usually on the scale of 80 to 200m per side. Simpler procedurally generated jobs often boil down to getting a squad of 2-4 footpads from one side of the map to the other safely in some fashion. Patroling enemies, traps, and other environmental factors do their best to get in the way. More on missions below.

This is not a CRPG as there's no walking around a large world map out of combat interacting with NPCs and clicking on vases. All that traditional RPG stuff is replaced by the xcom "base" mechanic which is just a dressed up menu system. Various NPC contacts will offer you jobs, the completion of which allow your footpads as well as the contacts to rise in reputation and influence. The base/safehouse is also a gathering & planning area where you do crafting, leveling, recruiting, paper doll dressup, etc. Story element dialogs with NPC contacts or between footpads are just text boxes alongside 3d character portraits. Footpad portraits use the same model/assets used in the tactical jobs. No voiceovers are planned.

Multiplayer is core to the design, but development and balancing will mostly be single player (so the dev controls all the footpads). Base mechanics are unique to each player, with the exception of the tavern. The tavern is the job kickoff gateway, and in multiplayer it's the place to connect with other players, either to recruit someone to fill an empty slot in one of your jobs, or take part in one of theirs (and receive a share of their spoils). It's possible there could be some sort of public chat or #lfg mechanism. But it's primarily per-job matchmaking, and perhaps buying temporary buffs (pre-job, as a formed party) from a barkeep or other vendor.

## Tactical layer

Tactical jobs consist of alternating player and environment turns until an end condition happens. A player turn consists of zero or more batches of actions, where batches are called "maneuvers" in game (and those terms are used interchangeably here). During a batch, players collaboratively plan actions within their footpads' remaining action budgets. The party commits each batch atomically, the game server resolves the actions within, and client browsers render those outcomes with purty animations. Players may then execute another batch based on the resulting game state or simply end the turn.

Maneuver submissions are party-wide synchronization boundaries. Individual footpads may choose to skip a maneuver, reserving their AP pending its outcome. But maneuver boundaries isolate the actions within and those boundaries are shared by all players in the group. Player A cannot batch independently from Player B. Green lighting a maneuver is a party wide decision.

A complete player turn consists of zero or more of these maneuvers and is followed by a complete environemnt turn. There are interrupt mechanics, where a turn may be interrupted by some trigger and grant actions to the passive side (riposte, etc), but otherwise all players act in their turn and the entire environment responds in theirs. Outcomes of an environment turn are revealed to the player as a single contiguous playback sequence. Maneuver/batch sequencing are multiplayer mechanics and make little sense for the environment.

Example multiplayer turn:

1. Minstrel begins playing "distract guards"
2. Renegade activates "shield allies"
3. Both travel towards the Guard and take a swing.
4. **Everyone clicks Execute Maneuver** [actions play out, guard ripostes, minstrel takes damage]
5. Minstrel consumes health potion as their last action
6. **Everyone clicks End Turn**

The group will choose actions collaboratively using a form of the single player interface augmented with suggestion, map pings, chat. The "suggestion" mechanism lets you propose an action for another player's footpad (to synergize with your own). After missions (on a hypothetical public hosted service), players may grade each other on the "pleasant scale" - hopefully to identify bad actors but also to provide people who "quarterback" excessively (and to the detriment of others) a gentle nudge to stop being a knowitall.

## Guiding principles

- Babylon.js for clientside rendering and animation, no other frameworks yet
- Use webaudio for now. I think convolver node and 3d panner can get us there
- No other npmjs dependencies without solid justification
- Spaghetti is not tolerated because avoiding a shit codebase is important. Always be cognizant of what has already been implemented. Abstract and adapt. Using AI is fine, slop is not. And slop layered on slop will eventually destroy the potential for human contributions.
- Speaking of AI, I hope to lean on it for the 3d asset pipeline until artists can be found. I'm acquainted with the technical concepts in code, but modeling is not one of my few core skills.

## Logistics and Planning

The plan is to support free offline play and self-hosting, with those progressions separate from any "official" accounts.

- **Code license:** [GNU AGPLv3](LICENSE) — covers all source code, build/pipeline scripts, HTML/CSS, and documentation.
- **Asset license:** See [ASSETS_LICENSE.md](ASSETS_LICENSE.md) — original Footpad assets are CC BY-SA 4.0, with explicit carve-outs for third-party assets and service outputs (such as Mixamo rigs/animations).

I would love to explore licensing actual recorded music from various folk artists for the tavern. If there's a universe where good songs could be licensed in return for attribution and a link to the spotify/youtube music page, that would be amazing. Which means it's probably not realistic. :(

Long term goal - fund official hosting through a subscription model after a free trial. If a public hosted multiplayer ever happens, people that use it must support it financially. Something like, make an official account, get some amount of free multiplayer play, then your account goes on ice (no multiplayer) and further progression on those footpads would be $4-6 a month.
