import type { PlayerId } from './unit.ts';

export interface EncounterPosting {
  id: string;
  hostId: PlayerId;
  encounterId: string;
  title: string;
}

export type TavernCommand =
  | { kind: 'listPostings' }
  | { kind: 'postEncounter'; encounterId: string }
  | { kind: 'joinPosting'; postingId: string }
  | { kind: 'chat'; text: string };
