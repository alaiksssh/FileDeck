// A PIN typed as on a phone's SIM card: one box per digit, a dot in each box once its digit is typed,
// and the box to fill next outlined. The real field lies over the boxes, invisible, so that typing,
// pasting and the phone's keypad work as in any field. Used by the PIN dialogs of the PC and the phone.
// It touches the DOM only: the main process never loads it.

export const PIN_MIN = 4;
export const PIN_MAX = 8;

/**
 * Wraps `input` in its boxes and returns the wrapper. `lengthOf()` gives the number of digits the
 * field takes, or null when it is not known (a new PIN, 4 to 8 digits): there are then always as many
 * boxes as digits typed, plus one, at least four. `onFull(input)` runs when the last digit is typed.
 */
export function pinCells(input, { lengthOf = () => null, onFull = () => {} } = {}) {
  const cells = document.createElement('div');
  cells.className = 'pin-cells-boxes';
  cells.setAttribute('aria-hidden', 'true');
  const wrap = document.createElement('div');
  wrap.className = 'pin-cells';
  wrap.append(cells, input);
  input.maxLength = PIN_MAX;
  input.setAttribute('inputmode', 'numeric');
  input.setAttribute('autocomplete', 'off');

  const paint = () => {
    const length = lengthOf();
    const typed = input.value.length;
    const count = length || Math.min(PIN_MAX, Math.max(PIN_MIN, typed + 1));
    const focused = document.activeElement === input;
    const boxes = [];
    for (let i = 0; i < count; i += 1) {
      const box = document.createElement('span');
      box.className = 'pin-box';
      if (i < typed) box.classList.add('filled');
      // The caret, as it were: the box the next digit goes in, or the last one once all are typed.
      if (focused && i === Math.min(typed, count - 1)) box.classList.add('current');
      boxes.push(box);
    }
    cells.replaceChildren(...boxes);
  };

  input.addEventListener('input', () => {
    // Digits only: anything else typed is dropped at once.
    input.value = input.value.replace(/\D/g, '').slice(0, lengthOf() || PIN_MAX);
    paint();
    const length = lengthOf() || PIN_MAX;
    if (input.value.length === length) onFull(input);
  });
  input.addEventListener('focus', paint);
  input.addEventListener('blur', paint);
  // Typing always adds at the end, as on a keypad: no caret to move inside the PIN.
  input.addEventListener('keydown', (event) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) event.preventDefault();
  });
  wrap.repaint = paint;
  paint();
  return wrap;
}
