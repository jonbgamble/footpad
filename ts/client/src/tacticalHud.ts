import { ATTACK_ABILITY_ID, getAbilityDef } from 'lib/ability.ts';
import type { EncounterState, MovePace } from 'lib/encounter.ts';
import { simulateManeuver } from 'lib/maneuver.ts';
import { ENV_OWNER_ID, type UnitId, type UnitState } from 'lib/unit.ts';
import type { TacticalWorld } from 'lib/world.ts';
import { isEditableTarget } from './camera.ts';
import type { Player } from './player.ts';

export type CommandSlotId = 'move' | 'attack' | 'distract' | 'guard' | 'item';

interface CommandSlotSpec {
  id: CommandSlotId;
  key: string;
  label: string;
  apCost: number;
  costLabel: string;
}

const COMMAND_SLOTS: readonly CommandSlotSpec[] = [
  { id: 'move', key: '1', label: 'Move', apCost: 1, costLabel: '1+ AP' },
  {
    id: 'attack',
    key: '2',
    label: 'Strike',
    apCost: getAbilityDef(ATTACK_ABILITY_ID).apCost,
    costLabel: `${getAbilityDef(ATTACK_ABILITY_ID).apCost} AP`,
  },
  { id: 'distract', key: '3', label: 'Distract', apCost: 2, costLabel: '2 AP' },
  { id: 'guard', key: '4', label: 'Brace', apCost: 1, costLabel: '1 AP' },
  { id: 'item', key: '5', label: 'Item', apCost: 1, costLabel: '1 AP' },
];

const PACE_OPTIONS: readonly { id: MovePace; label: string }[] = [
  { id: 'sneak', label: 'Sneak' },
  { id: 'sprint', label: 'Sprint' },
];

const PORTRAIT_TINTS = [
  'rgba(110, 231, 255, 0.28)',
  'rgba(232, 185, 79, 0.28)',
  'rgba(134, 214, 130, 0.26)',
  'rgba(196, 145, 224, 0.28)',
];

export interface TacticalHudState {
  selectedUnitId?: UnitId;
  pace: MovePace;
  activeSlot: CommandSlotId;
}

export type TacticalHudListener = (state: TacticalHudState, event?: string) => void;

export interface TacticalHud {
  readonly root: HTMLElement;
  readonly state: TacticalHudState;
  selectUnit(unitId: UnitId | undefined): void;
  setPace(pace: MovePace): void;
  selectSlot(slotId: CommandSlotId): void;
  setBanner(text: string): void;
  refresh(): void;
  subscribe(listener: TacticalHudListener): () => void;
  dispose(): void;
}

interface PortraitCard {
  btn: HTMLButtonElement;
  pips: HTMLElement;
  name: HTMLElement;
  ap: HTMLElement;
}

export function mountTacticalHud(
  container: HTMLElement,
  player: Player,
  getWorld?: () => TacticalWorld | undefined,
): TacticalHud {
  const hudRoot = document.createElement('div');
  hudRoot.className = 'tactical-hud';
  hudRoot.setAttribute('aria-label', 'Tactical HUD');

  const portraitBar = document.createElement('nav');
  portraitBar.className = 'portrait-bar';
  portraitBar.setAttribute('aria-label', 'Squad portraits');

  const turnBanner = document.createElement('div');
  turnBanner.className = 'turn-banner';
  turnBanner.setAttribute('role', 'status');
  turnBanner.textContent = 'Loading…';

  const commandBar = document.createElement('section');
  commandBar.className = 'command-bar';
  commandBar.setAttribute('aria-label', 'Tactical commands');

  const cmdStatus = document.createElement('div');
  cmdStatus.className = 'cmd-status';

  const paceGroup = document.createElement('div');
  paceGroup.className = 'pace-group cmd-group';
  paceGroup.setAttribute('role', 'group');
  paceGroup.setAttribute('aria-label', 'Movement pace');

  const abilityBar = document.createElement('div');
  abilityBar.className = 'ability-bar cmd-group';
  abilityBar.setAttribute('role', 'toolbar');
  abilityBar.setAttribute('aria-label', 'Abilities');

  const turnControls = document.createElement('div');
  turnControls.className = 'turn-controls cmd-group';

  commandBar.append(cmdStatus, paceGroup, abilityBar, turnControls);
  hudRoot.append(portraitBar, turnBanner, commandBar);
  container.append(hudRoot);

  const listeners = new Set<TacticalHudListener>();
  const portraits = new Map<UnitId, PortraitCard>();
  const state: TacticalHudState = {
    pace: 'sneak',
    activeSlot: 'move',
  };

  const emit = (event?: string) => {
    render();
    for (const listener of listeners) listener(state, event);
  };

  const selectUnit = (unitId: UnitId | undefined) => {
    if (state.selectedUnitId === unitId) return;
    state.selectedUnitId = unitId;
    const unit = player.snapshot.encounter?.units.find(u => u.id === unitId);
    emit(unit ? `Selected ${unit.name}` : undefined);
  };

  const setPace = (pace: MovePace) => {
    if (state.pace === pace && state.activeSlot === 'move') return;
    state.pace = pace;
    state.activeSlot = 'move';
    emit(`Pace: ${pace}`);
  };

  const selectSlot = (slotId: CommandSlotId) => {
    const next: CommandSlotId = state.activeSlot === slotId && slotId !== 'move' ? 'move' : slotId;
    if (state.activeSlot === next) return;
    state.activeSlot = next;
    const spec = COMMAND_SLOTS.find(s => s.id === next)!;
    emit(`Command: ${spec.label}`);
  };

  // Build static pace buttons
  paceGroup.replaceChildren();
  const paceBtns = new Map<MovePace, HTMLButtonElement>();
  for (const opt of PACE_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pace-btn';
    btn.textContent = opt.label;
    btn.addEventListener('click', () => setPace(opt.id));
    paceGroup.append(btn);
    paceBtns.set(opt.id, btn);
  }

  // Build static ability/command slot buttons
  abilityBar.replaceChildren();
  const slotBtns = new Map<CommandSlotId, HTMLButtonElement>();
  for (const spec of COMMAND_SLOTS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ability-slot';
    btn.title = `${spec.label} (${spec.costLabel}) [${spec.key}]`;

    const keyEl = document.createElement('span');
    keyEl.className = 'slot-key';
    keyEl.textContent = spec.key;

    const labelEl = document.createElement('span');
    labelEl.className = 'slot-label';
    labelEl.textContent = spec.label;

    const costEl = document.createElement('span');
    costEl.className = 'slot-cost';
    costEl.textContent = spec.costLabel;

    btn.append(keyEl, labelEl, costEl);
    btn.addEventListener('click', () => selectSlot(spec.id));
    abilityBar.append(btn);
    slotBtns.set(spec.id, btn);
  }

  // Build maneuver & turn submission buttons
  turnControls.replaceChildren();
  const btnClear = document.createElement('button');
  btnClear.type = 'button';
  btnClear.className = 'cmd-btn';
  btnClear.textContent = 'Clear';
  btnClear.addEventListener('click', () => player.clearPlan());

  const btnExecute = document.createElement('button');
  btnExecute.type = 'button';
  btnExecute.className = 'cmd-btn cmd-btn-execute';
  btnExecute.textContent = 'Execute';
  btnExecute.addEventListener('click', () => {
    if (player.snapshot.encounter?.phase === 'interrupt') {
      player.resolveInterrupt([]);
    } else {
      player.commitPlan();
    }
  });

  const btnEndTurn = document.createElement('button');
  btnEndTurn.type = 'button';
  btnEndTurn.className = 'cmd-btn';
  btnEndTurn.textContent = 'End Turn';
  btnEndTurn.addEventListener('click', () => player.endTurn());

  turnControls.append(btnClear, btnExecute, btnEndTurn);

  const ensurePortrait = (unit: UnitState, idx: number): PortraitCard => {
    let card = portraits.get(unit.id);
    if (card) return card;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'portrait-btn';
    btn.style.setProperty('--portrait-tint', PORTRAIT_TINTS[idx % PORTRAIT_TINTS.length]!);
    btn.addEventListener('click', () => selectUnit(unit.id));

    const art = document.createElement('div');
    art.className = 'portrait-art';

    const pips = document.createElement('div');
    pips.className = 'portrait-pips';
    art.append(pips);

    const footer = document.createElement('div');
    footer.className = 'portrait-footer';

    const name = document.createElement('span');
    name.className = 'portrait-name';

    const ap = document.createElement('span');
    ap.className = 'portrait-ap';

    footer.append(name, ap);
    btn.append(art, footer);
    card = { btn, pips, name, ap };
    portraits.set(unit.id, card);
    return card;
  };

  const renderPortraits = (
    squad: readonly UnitState[],
    encounter: EncounterState,
    remApByUnit: ReadonlyMap<UnitId, number> | undefined,
  ) => {
    const activeIds = new Set(squad.map(u => u.id));
    for (const [id, card] of portraits) {
      if (!activeIds.has(id)) {
        card.btn.remove();
        portraits.delete(id);
      }
    }

    const queuedIds = new Set(encounter.plan.map(a => a.unitId));
    squad.forEach((unit, idx) => {
      const card = ensurePortrait(unit, idx);
      if (portraitBar.children[idx] !== card.btn) {
        portraitBar.insertBefore(card.btn, portraitBar.children[idx] ?? null);
      }

      const remAp = remApByUnit?.get(unit.id) ?? unit.ap;
      const isSelected = unit.id === state.selectedUnitId;
      const isQueued = queuedIds.has(unit.id);

      card.btn.classList.toggle('is-selected', isSelected);
      card.btn.classList.toggle('is-queued', isQueued);
      card.btn.classList.toggle('is-spent', remAp <= 0);
      card.btn.setAttribute('aria-pressed', String(isSelected));

      card.name.textContent = unit.name;
      card.ap.textContent = remAp !== unit.ap ? `${unit.ap}→${remAp}` : `${unit.ap} AP`;

      while (card.pips.children.length < unit.maxAp) {
        const pip = document.createElement('span');
        pip.className = 'ap-pip';
        card.pips.append(pip);
      }
      while (card.pips.children.length > unit.maxAp) {
        card.pips.lastElementChild?.remove();
      }
      for (let i = 0; i < unit.maxAp; i++) {
        const pip = card.pips.children[i]!;
        pip.className = i < remAp ? 'ap-pip is-avail' : i < unit.ap ? 'ap-pip is-queued' : 'ap-pip';
      }
    });
  };

  const render = () => {
    const encounter = player.snapshot.encounter;
    if (!encounter) {
      turnBanner.textContent = 'Loading…';
      delete turnBanner.dataset.turn;
      delete turnBanner.dataset.phase;
      cmdStatus.hidden = true;
      portraitBar.replaceChildren();
      portraits.clear();
      for (const btn of paceBtns.values()) btn.disabled = true;
      for (const btn of slotBtns.values()) btn.disabled = true;
      btnClear.disabled = true;
      btnExecute.disabled = true;
      btnEndTurn.disabled = true;
      return;
    }

    const squad = encounter.units.filter(u => u.ownerId !== ENV_OWNER_ID);
    if (!state.selectedUnitId || !squad.some(u => u.id === state.selectedUnitId)) {
      state.selectedUnitId = squad[0]?.id;
    }

    const hasPlan = encounter.plan.length > 0;
    const sim = hasPlan ? simulateManeuver(encounter.units, encounter.plan, getWorld?.()) : undefined;
    const remApByUnit = sim?.ok ? sim.remainingAp : undefined;

    renderPortraits(squad, encounter, remApByUnit);

    turnBanner.dataset.turn = encounter.turn;
    turnBanner.dataset.phase = encounter.phase;
    if (encounter.turn === 'env') {
      turnBanner.textContent = `Round ${encounter.round} · Environment Turn`;
    } else if (encounter.phase === 'interrupt') {
      turnBanner.textContent = `Interrupt · ${encounter.activeInterrupt?.reason ?? 'Action Required'}`;
    } else if (encounter.phase === 'playback') {
      turnBanner.textContent = `Round ${encounter.round} · Executing Maneuver`;
    } else if (encounter.phase === 'complete') {
      turnBanner.textContent = 'Encounter Complete';
    } else {
      turnBanner.textContent = `Round ${encounter.round} · Player Turn`;
    }

    const canPlan = encounter.turn === 'player' && encounter.phase === 'planning';
    const selected = squad.find(u => u.id === state.selectedUnitId);
    const selectedRemAp = selected ? (remApByUnit?.get(selected.id) ?? selected.ap) : 0;

    for (const [pace, btn] of paceBtns) {
      btn.classList.toggle('is-active', state.pace === pace);
      btn.disabled = !canPlan || !selected;
    }

    for (const spec of COMMAND_SLOTS) {
      const btn = slotBtns.get(spec.id)!;
      const affordable = selectedRemAp >= spec.apCost;
      if (!affordable && state.activeSlot === spec.id && spec.id !== 'move') {
        state.activeSlot = 'move';
      }
      btn.classList.toggle('is-active', state.activeSlot === spec.id);
      btn.disabled = !canPlan || !selected || !affordable;
    }

    const activeSpec = COMMAND_SLOTS.find(s => s.id === state.activeSlot)!;
    cmdStatus.hidden = !selected;
    if (selected) {
      const modeLabel = state.activeSlot === 'move'
        ? `${activeSpec.label} (${state.pace})`
        : activeSpec.label;
      const batchNote = hasPlan ? ` · ${encounter.plan.length} staged` : '';
      cmdStatus.textContent =
        `${selected.name} · ${modeLabel} · ${selectedRemAp}/${selected.maxAp} AP${batchNote}`;
    }

    btnClear.disabled = !canPlan || !hasPlan;
    if (encounter.phase === 'interrupt') {
      btnExecute.textContent = 'Continue';
      btnExecute.disabled = false;
    } else {
      btnExecute.textContent = hasPlan ? `Execute (${encounter.plan.length})` : 'Execute';
      btnExecute.disabled = !canPlan || !hasPlan;
    }
    btnEndTurn.disabled = !canPlan;
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.repeat || isEditableTarget(ev.target)) return;
    const encounter = player.snapshot.encounter;
    if (!encounter) return;

    if (ev.code === 'Tab') {
      const squad = encounter.units.filter(u => u.ownerId !== ENV_OWNER_ID);
      if (squad.length > 1) {
        ev.preventDefault();
        const curIdx = squad.findIndex(u => u.id === state.selectedUnitId);
        const step = ev.shiftKey ? -1 : 1;
        const nextIdx = (Math.max(0, curIdx) + step + squad.length) % squad.length;
        selectUnit(squad[nextIdx]!.id);
      }
      return;
    }

    if (ev.code === 'Escape' && state.activeSlot !== 'move') {
      ev.preventDefault();
      selectSlot('move');
      return;
    }

    if (encounter.turn !== 'player' || encounter.phase !== 'planning') return;

    if (ev.code === 'Space' && encounter.plan.length > 0) {
      ev.preventDefault();
      player.commitPlan();
      return;
    }

    const slot = COMMAND_SLOTS.find(s => `Digit${s.key}` === ev.code);
    if (slot && !slotBtns.get(slot.id)?.disabled) {
      ev.preventDefault();
      selectSlot(slot.id);
    }
  };

  const unsubPlayer = player.subscribe(() => render());
  window.addEventListener('keydown', onKeyDown);

  return {
    root: hudRoot,
    state,
    selectUnit,
    setPace,
    selectSlot,
    setBanner(text) {
      turnBanner.textContent = text;
    },
    refresh: render,
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
    dispose() {
      unsubPlayer();
      window.removeEventListener('keydown', onKeyDown);
      portraits.clear();
      hudRoot.remove();
    },
  };
}
