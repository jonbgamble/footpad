/**
 * Placeholder for shard-side actor & pod turn-resolution logic.
 *
 * - An *actor* is any individual entity that acts or is acted on during a turn
 *   (footpad, guard, escorted NPC, drifting cloud, hazard).
 * - A *pod* groups actors (size 1..N) that share a patrol graph/target,
 *   activate together, and can split or merge mid-mission.
 *
 * Deferred until NEXT.md item 4 (patrol alert transitions & combat resolution):
 * introduce the discriminated-union runtime types (splitting out of `lib/gameJunk`),
 * move pod runtime state off `MissionSession.patrolTargets`, and add `<type>-<id>`
 * ID helpers alongside status/condition handling here.
 */
export {};
