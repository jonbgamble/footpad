import type { Vec3 } from './math.ts';

export type PlayerId = string;
export type UnitId = string;
export const ENV_OWNER_ID: PlayerId = 'env';

export type GearSlot = 'helm' | 'weapon' | 'offhand';

export interface UnitAppearance {
  archetype: string;
  outfit: string;
  hair?: string;
  baseTint?: string;
  equip?: Partial<Record<GearSlot, string>>;
  tints?: Record<string, string>;
}

export interface UnitState {
  id: UnitId;
  name: string;
  ownerId: PlayerId;
  position: Vec3;
  facing?: number;
  hp: number;
  maxHp: number;
  ap: number;
  maxAp: number;
  moveRate: number;
  appearance?: UnitAppearance;
}
