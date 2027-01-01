/** Wrap a `<select>` with `<` and `>` buttons that step through its options. */
export function wrapSelectStepper(select: HTMLSelectElement) {
  const element = document.createElement('div');
  element.className = 'select-stepper';
  const label = select.getAttribute('aria-label') ?? 'option';
  const prev = document.createElement('button');
  const next = document.createElement('button');
  prev.type = next.type = 'button';
  prev.textContent = '<';
  next.textContent = '>';
  prev.setAttribute('aria-label', `Previous ${label}`);
  next.setAttribute('aria-label', `Next ${label}`);
  const sync = () => {
    const disabled = select.disabled || select.options.length === 0;
    prev.disabled = disabled || select.selectedIndex <= 0;
    next.disabled = disabled || select.selectedIndex >= select.options.length - 1;
  };
  const step = (delta: number) => {
    const index = select.selectedIndex + delta;
    if (select.disabled || index < 0 || index >= select.options.length) return;
    select.selectedIndex = index;
    sync();
    select.dispatchEvent(new Event('change'));
  };
  prev.onclick = () => step(-1);
  next.onclick = () => step(1);
  select.addEventListener('change', sync);
  if (select.parentNode) select.replaceWith(element);
  element.append(prev, select, next);
  sync();
  return { element, select, sync };
}
