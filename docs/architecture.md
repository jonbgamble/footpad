# Architecture

The eventual goal for Footpad is multiplayer and single player, both through a web browser or a webkit/chromium app shell on non-web platforms. A public, official monolith (golang) app server handles accounts, sensitive player data, player shard assignment, and inter-shard coordination. The next backend layer is one or more shards which are regional gameplay servers. The gameplay servers are node typescript apps that track mission state & outcomes, player communication, and safehouse outcomes for some number of connected players. A shard maintains a persistent websocket connection to the monolith, and a persistent connection to every player assigned to that shard. During development, we can ignore most aspects of the golang monolith and multi-sharding. Choose node for the game server so it maps cleanly to a web worker variant which runs in the player's browser (for single player).

## Gameplay loops

Gameplay is split between home base (strategic layer) and jobs (tactical).

This is not a CRPG as there's no walking around a large world map out of combat interacting with NPCs and clicking on vases. All that traditional RPG stuff is replaced by the xcom "base" mechanic which is just a dressed up menu system. Various NPC contacts will offer you jobs, the completion of which allow your footpads as well as the contacts to rise in reputation and influence. The base/safehouse is also a gathering & planning area where you do crafting, leveling, recruiting, paper doll dressup, etc. Story element dialogs with NPC contacts or between footpads are just text boxes alongside 3d character portraits. Footpad portraits use the same model/assets used in the tactical jobs. No voiceovers are planned.

See [base.md](base.md) for the planned base rooms and UI layout.

## Multiplayer

Multiplayer is core to the design, but development and balancing will mostly be single player (so the dev controls all the footpads). Base mechanics are unique to each player, with the exception of the tavern. The tavern is the job kickoff gateway, and in multiplayer it's the place to connect with other players, either to recruit someone to fill an empty slot in one of your jobs, or take part in one of theirs (and receive a share of their spoils). It's possible there could be some sort of public chat or #lfg mechanism. But it's primarily per-job matchmaking, and perhaps buying temporary buffs (pre-job, as a formed party) from a barkeep or other vendor.
