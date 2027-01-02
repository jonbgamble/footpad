import type { UnitAppearance } from 'lib/unit.ts';
import type { EditorMode } from '../mode.ts';
import { wrapSelectStepper } from '../selectStepper.ts';
import { appearancesPath, loadAppearances, saveAppearances } from './appearances.ts';
import { renderModelFields } from './modelFields.ts';
import { createUnitPreview } from './unitPreview.ts';
import { openUnitWorkspace } from './unitWorkspace.ts';

export function createUnitMode(): EditorMode {
  return {
    id: 'units',
    label: 'Unit',
    route: '/units',
    mount(ctx) {
      const { stage, topbar, leftPanel, rightPanel, bottomPanel, docStatus } = ctx;
      topbar.hidden = leftPanel.hidden = rightPanel.hidden = false;
      bottomPanel.hidden = true;
      docStatus.className = '';
      docStatus.textContent = 'Loading...';
      const canvas = document.createElement('canvas');
      canvas.className = 'editor-viewport';
      stage.replaceChildren(canvas);
      leftPanel.replaceChildren();
      rightPanel.innerHTML = `
        <div class="section">
          <div class="section-head"><span class="section-title">Appearance</span><span id="kind"></span></div>
          <select aria-label="Appearance"></select>
          <div class="btn-grid"><button>New</button><button>Duplicate</button><button>Rename</button><button>Delete</button></div>
        </div>
        <div class="section" id="animation"></div>
        <fieldset class="section" id="model"></fieldset>
        <output role="status"></output>`;
      const select = rightPanel.querySelector('select')!;
      const appearanceStepper = wrapSelectStepper(select);
      const kind = rightPanel.querySelector<HTMLElement>('#kind')!;
      const model = rightPanel.querySelector('fieldset')!;
      const animation = rightPanel.querySelector<HTMLElement>('#animation')!;
      const message = rightPanel.querySelector('output')!;
      const [create, duplicate, rename, remove] = rightPanel.querySelectorAll<HTMLButtonElement>(
        '.btn-grid button',
      );
      const report = (err: unknown) => {
        message.value = err instanceof Error ? err.message : String(err);
      };
      let dispose: (() => void) | undefined;
      let onRefresh: ((previousUrls: Map<string, string>) => Promise<void>) | undefined;
      async function start() {
        const data = await loadAppearances();
        const workspace = await openUnitWorkspace();
        if (!canvas.isConnected) {
          workspace.close();
          return;
        }
        const { state, save } = workspace;
        const preview = createUnitPreview(canvas, animation, state, save);
        dispose = () => {
          preview.dispose();
          workspace.close();
        };
        leftPanel.innerHTML = `
          <div class="section">
            <div class="section-title">Catalog</div>
            <button id="publish">Save catalog</button>
            <button id="discard">Discard</button>
          </div>`;
        const publish = leftPanel.querySelector<HTMLButtonElement>('#publish')!;
        const discard = leftPanel.querySelector<HTMLButtonElement>('#discard')!;
        let busy = false;
        let reloadCustom = false;
        const custom = () => state.draft?.custom ?? data.custom;
        const current = () =>
          Object.hasOwn(data.defaults, select.value)
            ? data.defaults[select.value]!
            : custom()[select.value]!;
        function status() {
          const conflict = state.draft
            && JSON.stringify(state.draft.previous) !== JSON.stringify(data.custom);
          docStatus.textContent = conflict ? 'Catalog conflict' : state.draft ? 'Unsaved changes' : 'Saved';
          docStatus.classList.toggle('dirty', !!state.draft);
          publish!.disabled = busy || !state.draft || !!conflict;
          discard!.disabled = busy || !state.draft;
          rightPanel.inert = busy;
          save();
        }
        function edit() {
          state.draft ??= { previous: data.custom, custom: { ...data.custom } };
          status();
          return state.draft.custom;
        }
        function update(next: UnitAppearance, rebuild = true) {
          edit()[select.value] = next;
          if (JSON.stringify(state.draft!.custom) === JSON.stringify(data.custom)) delete state.draft;
          if (rebuild) render();
          else {
            status();
            preview.show(data.catalog, next, select.value).catch(report);
          }
        }
        function render(name = select.value) {
          const { defaults, catalog } = data;
          const names = [...Object.keys(defaults), ...Object.keys(custom()).sort()];
          select.replaceChildren(...names.map(key => new Option(key, key)));
          appearanceStepper.sync();
          select.value = state.selected = names.includes(name) ? name : names[0]!;
          const locked = Object.hasOwn(defaults, select.value);
          kind.textContent = locked ? 'Read only' : 'Custom';
          model.disabled = rename!.disabled = remove!.disabled = locked;
          message.value = '';
          status();
          const app = current();
          renderModelFields(model, catalog, app, update);
          preview.show(catalog, app, select.value).catch(report);
        }
        function nameAppearance(action: 'New' | 'Duplicate' | 'Rename') {
          const name = prompt(`${action} appearance`, action === 'Rename' ? select.value : '')?.trim();
          if (!name) return;
          if (Object.hasOwn(data.defaults, name) || Object.hasOwn(custom(), name) || name === '__proto__') {
            message.value = 'Name already in use or reserved';
            return;
          }
          const app = current();
          const entries = edit();
          if (action === 'Rename') delete entries[select.value];
          entries[name] = action === 'New' ? { archetype: app.archetype, outfit: 'base' } : { ...app };
          render(name);
        }
        create!.onclick = () => nameAppearance('New');
        duplicate!.onclick = () => nameAppearance('Duplicate');
        rename!.onclick = () => nameAppearance('Rename');
        remove!.onclick = () => {
          if (!confirm(`Delete ${select.value}?`)) return;
          const fallback = current().archetype;
          delete edit()[select.value];
          render(fallback);
        };
        select.onchange = () => render();
        discard!.onclick = () => {
          if (!confirm('Discard all unsaved appearance changes?')) return;
          delete state.draft;
          render();
        };
        async function request(previousUrls?: Map<string, string>) {
          busy = true;
          status();
          try {
            if (!previousUrls && state.draft) {
              reloadCustom = true;
              await saveAppearances(state.draft.previous, state.draft.custom);
              reloadCustom = false;
              data.custom = state.draft.custom;
              delete state.draft;
            } else if (previousUrls) {
              preview.retire(previousUrls.values());
              reloadCustom ||= previousUrls.has(appearancesPath);
              Object.assign(data, await loadAppearances(reloadCustom ? undefined : data.custom));
              reloadCustom = false;
            }
            if (canvas.isConnected) render();
          } catch (err) {
            report(err);
          } finally {
            busy = false;
            if (canvas.isConnected) status();
          }
        }
        onRefresh = previousUrls => request(previousUrls);
        publish!.onclick = () => request();
        render(state.selected);
      }
      start().catch(report);
      return {
        onAssetsRefreshed: previousUrls => onRefresh?.(previousUrls),
        dispose() {
          dispose?.();
          rightPanel.inert = false;
          stage.replaceChildren();
          leftPanel.replaceChildren();
          rightPanel.replaceChildren();
        },
      };
    },
  };
}
