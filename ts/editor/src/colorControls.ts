type Triple = [number, number, number];
type Mode = 'hsl' | 'rgb';

const channels: Record<Mode, Array<[string, number]>> = {
  hsl: [['H', 360], ['S', 100], ['L', 100], ['A', 100]],
  rgb: [['R', 255], ['G', 255], ['B', 255], ['A', 100]],
};
const copyHint = 'shift-click to copy';

let pickerMode: Mode = 'hsl';
let picking: { swatch: HTMLButtonElement; element: HTMLElement } | undefined;

/** A color panel with a hex tooltip: shift click copies, plain click runs `activate` unless disabled. */
export function colorSwatch(label: string, hex: string, activate: (swatch: HTMLButtonElement) => void) {
  const element = document.createElement('span');
  element.className = 'color-swatch';
  const swatch = document.createElement('button');
  swatch.type = 'button';
  swatch.setAttribute('aria-label', label);
  paint(swatch, hex);
  element.append(swatch);
  let tip: HTMLElement | undefined;
  const hint = document.createElement('small');

  function show() {
    if (tip) return;
    tip = document.createElement('span');
    tip.className = 'color-tip';
    tip.popover = 'manual';
    hint.textContent = copyHint;
    tip.append(swatch.value, hint);
    element.append(tip);
    tip.showPopover();
    const at = element.getBoundingClientRect();
    const below = at.bottom + 4;
    const { offsetWidth: width, offsetHeight: height } = tip;
    place(tip, at.left + (at.width - width) / 2, below + height > innerHeight ? at.top - height - 4 : below);
  }
  function hide() {
    tip?.remove();
    tip = undefined;
  }
  async function copy() {
    show();
    try {
      await navigator.clipboard.writeText(swatch.value);
      hint.textContent = 'copied';
    } catch {
      hint.textContent = 'copy failed';
    }
  }

  element.onmouseenter = show;
  element.onmouseleave = hide;
  swatch.onfocus = () => {
    if (swatch.matches(':focus-visible')) show();
  };
  swatch.onblur = hide;
  element.onclick = ev => {
    if (ev.shiftKey) copy();
    else if (!swatch.matches(':disabled')) {
      hide();
      activate(swatch);
    }
  };
  return element;
}

/**
 * Edits a `colorSwatch` live from a popover owned by `host`, so that re-rendering the host dismisses it.
 * Alpha is offered only for `#rrggbbaa` colors.
 */
export function openColorPicker(
  host: HTMLElement,
  swatch: HTMLButtonElement,
  input: (hex: string) => void,
  cancel: () => void,
) {
  if (picking?.swatch === swatch && picking.element.isConnected) return;
  picking?.element.remove();

  const initial = swatch.value;
  const bytes = fromHex(initial);
  const translucent = bytes.length === 4;
  let rgb = bytes.slice(0, 3) as Triple;
  let hsl = toHsl(rgb);
  let alpha = (bytes[3] ?? 255) / 2.55;

  const element = document.createElement('div');
  element.className = 'color-picker';
  element.popover = 'manual';
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-label', swatch.getAttribute('aria-label')!);

  const modes = document.createElement('div');
  modes.className = 'btn-group';
  const modeButtons = (['hsl', 'rgb'] as const).map(mode => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = mode.toUpperCase();
    button.onclick = () => {
      pickerMode = mode;
      hsl = toHsl(rgb);
      sync();
    };
    modes.append(button);
    return [mode, button] as const;
  });
  element.append(modes);

  const values = () => [...(pickerMode === 'rgb' ? rgb : hsl), alpha];
  const rows = channels.rgb.slice(0, bytes.length).map((_, index) => {
    const row = document.createElement('div');
    row.className = 'color-channel';
    const name = document.createElement('span');
    const range = document.createElement('input');
    const number = document.createElement('input');
    range.type = 'range';
    number.type = 'number';
    range.min = number.min = '0';
    for (const control of [range, number]) {
      control.oninput = () => {
        if (!control.value) return;
        const value = Math.min(Math.max(Number(control.value), 0), Number(control.max));
        if (index === 3) alpha = value;
        else if (pickerMode === 'rgb') rgb[index] = value;
        else {
          hsl[index] = value;
          rgb = fromHsl(hsl);
        }
        sync(control);
        commit();
      };
    }
    number.onchange = () => sync();
    row.append(name, range, number);
    element.append(row);
    return { name, range, number };
  });

  const hex = document.createElement('input');
  hex.className = 'color-hex';
  hex.spellcheck = false;
  hex.setAttribute('aria-label', 'Hex color');
  hex.oninput = () => {
    const typed = fromHex(hex.value.trim());
    const valid = typed.length === 3 || (translucent && typed.length === 4);
    hex.ariaInvalid = String(!valid);
    if (!valid) return;
    rgb = typed.slice(0, 3) as Triple;
    hsl = toHsl(rgb);
    alpha = (typed[3] ?? 255) / 2.55;
    sync(hex);
    commit();
  };
  element.append(hex);

  function currentHex() {
    return toHex(translucent ? [...rgb, alpha * 2.55] : rgb);
  }
  function commit() {
    paint(swatch, currentHex());
    input(swatch.value);
  }
  function sync(source?: HTMLInputElement) {
    if (source !== hex) {
      hex.value = currentHex();
      hex.ariaInvalid = 'false';
    }
    for (const [mode, button] of modeButtons) {
      button.classList.toggle('active', mode === pickerMode);
      button.setAttribute('aria-pressed', String(mode === pickerMode));
    }
    const current = values();
    rows.forEach(({ name, range, number }, index) => {
      const [label, max] = channels[pickerMode][index]!;
      name.textContent = label;
      for (const control of [range, number]) {
        control.max = String(max);
        control.setAttribute('aria-label', label);
        if (control !== source) control.value = String(Math.round(current[index]!));
      }
    });
  }

  function close() {
    element.remove();
    swatch.focus({ focusVisible: false } as FocusOptions);
  }
  function revert() {
    paint(swatch, initial);
    cancel();
    close();
  }
  const actions = document.createElement('div');
  actions.className = 'color-actions';
  for (const [label, action] of [['OK', close], ['Cancel', revert]] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = action;
    actions.append(button);
  }
  element.append(actions);
  element.onkeydown = ev => {
    ev.stopPropagation();
    if (ev.key === 'Escape') revert();
  };

  sync();
  host.append(element);
  element.showPopover();
  picking = { swatch, element };
  const at = swatch.getBoundingClientRect();
  place(element, at.left - element.offsetWidth - 8, at.top);
  modeButtons.find(([mode]) => mode === pickerMode)![1].focus();
}

function paint(swatch: HTMLButtonElement, hex: string) {
  swatch.value = swatch.style.background = hex;
}

function place(element: HTMLElement, x: number, y: number) {
  element.style.left = `${Math.max(4, Math.min(x, innerWidth - element.offsetWidth - 4))}px`;
  element.style.top = `${Math.max(4, Math.min(y, innerHeight - element.offsetHeight - 4))}px`;
}

/** Bytes of `#rrggbb` or `#rrggbbaa`, otherwise empty. */
function fromHex(hex: string) {
  return /^#([\da-f]{6}|[\da-f]{8})$/i.test(hex)
    ? hex.slice(1).match(/../g)!.map(byte => parseInt(byte, 16))
    : [];
}

function toHex(bytes: number[]) {
  return `#${bytes.map(byte => Math.round(byte).toString(16).padStart(2, '0')).join('')}`;
}

function toHsl(rgb: Triple): Triple {
  const [r, g, b] = rgb.map(value => value / 255) as Triple;
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  const l = max - delta / 2;
  const h = !delta
    ? 0
    : max === r
    ? ((g - b) / delta + 6) % 6
    : max === g
    ? (b - r) / delta + 2
    : (r - g) / delta + 4;
  return [h * 60, delta ? (delta / (1 - Math.abs(2 * l - 1))) * 100 : 0, l * 100];
}

function fromHsl([h, s, l]: Triple): Triple {
  const chroma = (s / 100) * Math.min(l / 100, 1 - l / 100);
  return [0, 8, 4].map(n => {
    const k = (n + h / 30) % 12;
    return 255 * (l / 100 - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  }) as Triple;
}
