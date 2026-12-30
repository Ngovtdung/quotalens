const read = (n: Node | null, name: string) => (n instanceof Element ? n.getAttribute(name) : null);
const keyOf = (n: Node | null) => read(n, 'data-key');

function syncAttributes(from: Element, to: Element): void {
  const keepOpen = from.nodeName === 'DETAILS';
  for (const { name } of [...from.attributes]) {
    if (to.hasAttribute(name) || (keepOpen && name === 'open')) continue;
    from.removeAttribute(name);
    if (name === 'checked') (from as HTMLInputElement).checked = false;
    if (name === 'selected') (from as HTMLOptionElement).selected = false;
  }
  for (const { name, value } of [...to.attributes]) {
    if (from.getAttribute(name) === value || (keepOpen && name === 'open')) continue;
    from.setAttribute(name, value);
    if (name === 'value' && from instanceof HTMLInputElement) from.value = value;
    if (name === 'checked') (from as HTMLInputElement).checked = true;
    if (name === 'selected') (from as HTMLOptionElement).selected = true;
  }
}

function morph(from: Element, to: Element | DocumentFragment): void {
  const keyed = new Map([...from.children].filter((c) => keyOf(c) !== null).map((c) => [keyOf(c), c]));
  let cur: ChildNode | null = from.firstChild;
  for (const next of [...to.childNodes]) {
    const key = keyOf(next);
    const match: ChildNode | null = key === null ? cur : (keyed.get(key) ?? null);
    if (!match || match.nodeName !== next.nodeName || keyOf(match) !== key || read(match, 'name') !== read(next, 'name')) {
      from.insertBefore(next, cur);
      continue;
    }
    keyed.delete(key);
    if (match === cur) cur = cur.nextSibling;
    else from.insertBefore(match, cur);
    if (match.isEqualNode(next)) continue;
    if (match instanceof Element) {
      syncAttributes(match, next as Element);
      morph(match, next as Element);
    } else {
      match.nodeValue = next.nodeValue;
    }
  }
  while (cur) {
    const gone: ChildNode = cur;
    cur = cur.nextSibling;
    gone.remove();
  }
}

export function patch(root: Element, next: Element | DocumentFragment): void {
  const focused = document.activeElement as HTMLElement | null;
  const typing = focused instanceof HTMLInputElement ? focused : null;
  const [start, end] = [typing?.selectionStart ?? null, typing?.selectionEnd ?? null];
  morph(root, next);
  if (!focused || focused === document.activeElement || !root.contains(focused)) return;
  focused.focus({ preventScroll: true });
  if (typing && start !== null) typing.setSelectionRange(start, end);
}
