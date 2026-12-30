const VOID = new Set(['INPUT', 'BR', 'PATH', 'LINE', 'POLYLINE', 'POLYGON', 'CIRCLE', 'RECT', 'STOP']);
const TEXT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const plain = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, k) => TEXT[k]);

class Node {
  constructor(nodeName) {
    this.nodeName = nodeName;
    this.childNodes = [];
    this.parentNode = null;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get nextSibling() {
    const all = this.parentNode?.childNodes ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  get children() {
    return this.childNodes.filter((n) => n instanceof Element);
  }
  contains(other) {
    return other === this || this.childNodes.some((n) => n.contains(other));
  }
  remove() {
    if (!this.parentNode) return;
    if (this.contains(document.activeElement)) document.activeElement = null;
    this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
    this.parentNode = null;
  }
  insertBefore(node, before) {
    node.remove();
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parentNode = this;
  }
  get outer() {
    return this.nodeValue ?? this.childNodes.map((n) => n.outer).join('');
  }
  isEqualNode(other) {
    return this.outer === other.outer;
  }
}

class Element extends Node {
  constructor(nodeName) {
    super(nodeName);
    this.map = new Map();
  }
  get attributes() {
    return [...this.map].map(([name, value]) => ({ name, value }));
  }
  getAttribute(name) {
    return this.map.get(name) ?? null;
  }
  hasAttribute(name) {
    return this.map.has(name);
  }
  setAttribute(name, value) {
    this.map.set(name, value);
  }
  removeAttribute(name) {
    this.map.delete(name);
  }
  get outer() {
    return `<${this.nodeName}${[...this.map].map(([k, v]) => ` ${k}="${v}"`).join('')}>${super.outer}</${this.nodeName}>`;
  }
  find(test) {
    for (const c of this.children) {
      const hit = test(c) ? c : c.find(test);
      if (hit) return hit;
    }
    return null;
  }
  field(name) {
    return this.find((e) => e.getAttribute('name') === name);
  }
  focus() {
    document.activeElement = this;
  }
}

class HTMLInputElement extends Element {
  selectionStart = 0;
  selectionEnd = 0;
  setSelectionRange(a, b) {
    this.selectionStart = a;
    this.selectionEnd = b;
  }
}
class HTMLOptionElement extends Element {}

const document = { activeElement: null };
Object.assign(globalThis, { Element, HTMLInputElement, HTMLOptionElement, document });

export function parse(html) {
  const root = new Element('ROOT');
  let at = root;
  for (const [, close, tag, attrs, self, text] of html.matchAll(/<(\/?)([a-z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/gi)) {
    if (text !== undefined) {
      const node = new Node('#text');
      node.nodeValue = plain(text);
      at.insertBefore(node, null);
      continue;
    }
    const name = tag.toUpperCase();
    if (close) {
      if (at.nodeName !== name) throw new Error(`Thẻ lệch: </${tag}> trong ${at.nodeName}`);
      at = at.parentNode;
      continue;
    }
    const el = name === 'INPUT' ? new HTMLInputElement(name) : name === 'OPTION' ? new HTMLOptionElement(name) : new Element(name);
    for (const [, k, v = ''] of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) el.setAttribute(k, plain(v));
    if (name === 'INPUT') el.value = el.getAttribute('value') ?? '';
    at.insertBefore(el, null);
    if (!self && !VOID.has(name)) at = el;
  }
  if (at !== root) throw new Error(`Thẻ chưa đóng: ${at.nodeName}`);
  return root;
}
