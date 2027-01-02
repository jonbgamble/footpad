import { dist3, type Vec3 } from './math.ts';

export interface AbilityDef {
  id: string;
  apCost: number;
  range?: number;
  damage?: number;
  requiresTarget?: boolean;
}

export const ATTACK_ABILITY_ID = 'attack';

// Minimal built-in ability table until data-driven class/item ability catalogs land.
export const DEFAULT_ABILITIES: Readonly<Record<string, AbilityDef>> = {
  [ATTACK_ABILITY_ID]: { id: ATTACK_ABILITY_ID, apCost: 2, range: 2.5, damage: 4, requiresTarget: true },
};

const FALLBACK_ABILITY_COST = 1;

export function getAbilityDef(abilityId: string): AbilityDef {
  return DEFAULT_ABILITIES[abilityId] ?? { id: abilityId, apCost: FALLBACK_ABILITY_COST };
}

export function abilityApCost(abilityId: string): number {
  return getAbilityDef(abilityId).apCost;
}

export function isInAbilityRange(abilityId: string, from: Vec3, to: Vec3): boolean {
  const { range } = getAbilityDef(abilityId);
  return range === undefined || dist3(from, to) <= range + 1e-3;
}
