## Lore

Footpad takes plade in a medieval era universe. The player starts out as a ne'er do well son/daughter of a rich and powerful lord. Their mother was taken by the plague a few years back and the time since has seen the player sink into the shady underworld with some unsavory friends and even less savory hobbies. Basically, they've become a criminal. But with a good heart.

The game begins after a period where the father, part of a corrupt system of lords that keeps peasants downtrodden, has gone missing for a spell. While he's gone/missing, you pretty much have the run of the castle and buildings within its walls. These are not typically locations in the tactical layer, but a few carry skin deep 3d representations and can be "zoomed to" as part of a "click to navigate menu system" in the strategic layer (in tech docs just referred to as base or safehouse). This gameified menu system describes the period of gameplay between tactical missions.

## Notable base locations/menus:

Here we describe rooms in the castle. Tentatively navigable by clicking a corresponding rectangular icon button (there are 4-5 of them) superimposed at top right of the base canvas. Later we can replace with a zoomed out castle view, hollowed so you can see the important rooms. You click the exact room you want and the camera zooms you there.

### Dovecote (UI icon: pigeon/falcon, possibly caged)

A sparse room within the battlements contains a variable number of caged pigeons, targeting like 1-5 at any given time, which may have messages on their shanks (and in the UI - some attention drawing mechanism, mouseover, glowing effect, or outline to draw attention to those messages/pigeons as a click target). Click on a message and the NPC portrait of its sender will appear above (dream bubble style) as you read it. After reading a message, which is usually a mission offer but often related to a story event so these must be tracked, the player may or may not wish to respond which is usually "yes", "no" in some form. There may be consequences, even if just a small influence reduction for a "no" response. In terms of animations, stretch goal would be show the player interacting with the pigeons. Tricky parts can be occluded by the footpad's back, but hopefully their implied hand movements convey they're manipulating the pigeon. Stretch goal animation - player writes something on a tiny scroll, fastens to an unburdened pigeon's shank, then thrusts the pigeon out the window and it flies away. Delicate animations such as unraveling or attaching a message to/from a pigeon are nice to have but can be elided, implied, occluded. This room is primarily a job source, but the player may develop familiarity with many contacts, game lore, and concepts here.

- Asset needs: 3d environment (barren, easier to clean up pigeon shit), window outside showing day or night, bird mesh & textures, multiple idle bird animations, cages.

### Tavern (UI icon: beer stein)

Multiplayer job matchmaking/kickoff point and vendors of mission scoped buffs. For single player, it will just be an atmosphere screen where music is played and you can buy your team buffs prior to a job.

- Asset needs: 3d environment with a bar, table, and stage (for entertainers). Multiple units, random or from one or more pools. Tables have seated units, innkeep stands behind bar, eventually barmaids walking around. If it's all too busy for one angle, the camera can zoom around to focus on whatever's relevant to the current player location in menu-space (am I buying a buff, am I looking for mercs, am I watching the performers, etc). That's aspirational, a static 3d scene of a tavern full of units with some hustle and bustle is fine for now.

### Personal quarters / training (UI icon: paper doll / scarecrow)

Personal quarters / training room (icon: paper doll) - inventory, dressup, and leveling. When messing with the inventory or talent tree in the UI rectangle, you'll be shown wearing garb or practicing a selected talent on the 3d canvas.

Note - the inventory management part (sans 3d visualization) may need to be available during tactical missions. We can avoid this early by making loot drops "unidentified" and only usable after returning to base. But still, let's design the inventory & gear selection to place item sources and 2d paper doll drop locations within the same containing rectangle, es moduled up, with a clear I/O contract, ready and willing to take UI focus and be shown atop any canvas if we need it. From day one. This containing rectangle will also contain a representation of the skill tree, but that will be purely static outside of base - purely a reference.

- Asset needs: "my medieval room" 3d environemnt, target dummy model, player, gear meshes and textures for all available items and outfits, practice skill animations on dummy, and standing idle animation.

### Study / library (UI icon: ink & quill)

Study / library - Goal is for in game help system and basic lore to live here. This room MAY also be available during jobs for tactical reference. Perhaps when you're on a job and you visit the library - rather than the character being portrayed at a desk, their ghost will be shown instead (as if they are projecting themselves back to the castle in the spirit plane). We can ignore this room entirely until there's a decent amount of info solid enough to go in it.

- Asset needs: Maybe a 3d env backdrop, some gothic font, but this one starts with a topic picker and markdown viewer.
