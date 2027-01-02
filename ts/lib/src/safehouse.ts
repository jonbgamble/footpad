import type { PlayerId } from './unit.ts';

export interface SafehouseEncounter {
  id: string;
  contactId: string;
  title: string;
}

export interface SafehouseState {
  encounters: SafehouseEncounter[];
  reputation: Record<string, number>;
}

export type SafehouseCommand =
  | { kind: 'getState' }
  | { kind: 'acceptEncounter'; encounterId: string }
  | { kind: 'craft'; recipeId: string }
  | { kind: 'recruit'; candidateId: string };
