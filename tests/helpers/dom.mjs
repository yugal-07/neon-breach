// Minimal DOM/window stubs for loading the game's touch, shell and audio modules under Node.

export class ClassList {
  constructor() {
    this._set = new Set();
  }
  add(...names) {
    for (const name of names) if (name) this._set.add(name);
  }
  remove(...names) {
    for (const name of names) this._set.delete(name);
  }
  contains(name) {
    return this._set.has(name);
  }
  toggle(name, force) {
    if (force === undefined) {
      if (this._set.has(name)) {
        this._set.delete(name);
        return false;
      }
      this._set.add(name);
      return true;
    }
    if (force) {
      this._set.add(name);
      return true;
    }
    this._set.delete(name);
    return false;
  }
  get value() {
    return [...this._set].join(' ');
  }
  toString() {
    return this.value;
  }
}

export class Style {
  constructor() {
    this._props = new Map();
  }
  setProperty(name, value) {
    this._props.set(name, String(value));
  }
  getPropertyValue(name) {
    return this._props.get(name) ?? '';
  }
  removeProperty(name) {
    const prev = this.getPropertyValue(name);
    this._props.delete(name);
    return prev;
  }
}

export class EventTargetStub {
  constructor() {
    this._listeners = new Map();
  }
  addEventListener(type, fn, options) {
    if (!fn) return;
    const list = this._listeners.get(type) ?? [];
    list.push({ fn, options });
    this._listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((entry) => entry.fn === fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  listenerCount(type) {
    return (this._listeners.get(type) ?? []).length;
  }
  dispatchEvent(evt) {
    if (evt.target === undefined || evt.target === null) evt.target = this;
    evt.currentTarget = this;
    const list = [...(this._listeners.get(evt.type) ?? [])];
    for (const entry of list) entry.fn.call(this, evt);
    return !evt.defaultPrevented;
  }
}

export class FakeWindow extends EventTargetStub {
  constructor({ width = 800, height = 400, portraitByMedia = false } = {}) {
    super();
    this.innerWidth = width;
    this.innerHeight = height;
    this.portraitByMedia = portraitByMedia;
  }
  matchMedia(query) {
    const isPortrait = query.includes('portrait');
    return {
      media: query,
      matches: isPortrait ? this.portraitByMedia : false,
      addEventListener() {},
      removeEventListener() {},
    };
  }
}

function matchesSelector(el, selector) {
  return selector
    .split(',')
    .some((raw) => {
      let s = raw.trim();
      if (!s) return false;
      const tag = s.match(/^[a-zA-Z][\w-]*/);
      if (tag) {
        if (el.tagName.toLowerCase() !== tag[0].toLowerCase()) return false;
        s = s.slice(tag[0].length);
      }
      const tokens = s.match(/(\.[\w-]+|#[\w-]+|\[[^\]]+\])/g) ?? [];
      const leftover = s.replace(/(\.[\w-]+|#[\w-]+|\[[^\]]+\])/g, '').trim();
      if (leftover) return false;
      for (const token of tokens) {
        if (token[0] === '.') {
          if (!el.classList.contains(token.slice(1))) return false;
        } else if (token[0] === '#') {
          if (el.id !== token.slice(1)) return false;
        } else {
          const inner = token.slice(1, -1);
          const eq = inner.indexOf('=');
          if (eq === -1) {
            if (!el.hasAttribute(inner.trim())) return false;
          } else {
            const name = inner.slice(0, eq).trim();
            let value = inner.slice(eq + 1).trim();
            if (
              (value.startsWith('"') && value.endsWith('"')) ||
              (value.startsWith("'") && value.endsWith("'"))
            ) {
              value = value.slice(1, -1);
            }
            if (el.getAttribute(name) !== value) return false;
          }
        }
      }
      return true;
    });
}

export class FakeElement extends EventTargetStub {
  constructor(tagName, { id = '', ownerDocument = null, rect, classes = [] } = {}) {
    super();
    this.tagName = String(tagName).toUpperCase();
    this.id = '';
    this.classList = new ClassList();
    for (const cls of classes) this.classList.add(cls);
    this.style = new Style();
    this.dataset = {};
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this.textContent = '';
    this.ownerDocument = ownerDocument;
    this.pointerCaptures = [];
    this._rect = rect ?? { left: 0, top: 0, width: 126, height: 126, right: 126, bottom: 126 };
    if (id) this.setAttribute('id', id);
  }

  get className() {
    return this.classList.value;
  }
  set className(value) {
    this.classList = new ClassList();
    for (const cls of String(value).split(/\s+/)) {
      if (cls) this.classList.add(cls);
    }
  }

  setAttribute(name, value) {
    const stringValue = String(value);
    this.attributes.set(name, stringValue);
    if (name === 'id') {
      this.id = stringValue;
      if (this.ownerDocument) this.ownerDocument._register(this);
    }
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[key] = stringValue;
    }
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    if (!child.ownerDocument && this.ownerDocument) {
      child.ownerDocument = this.ownerDocument;
      this.ownerDocument._registerTree(child);
    }
    return child;
  }

  getBoundingClientRect() {
    return { ...this._rect };
  }
  setPointerCapture(pointerId) {
    this.pointerCaptures.push(pointerId);
  }
  releasePointerCapture() {}

  _descendants(out = []) {
    for (const child of this.children) {
      out.push(child);
      child._descendants(out);
    }
    return out;
  }
  querySelector(selector) {
    return this._descendants().find((el) => matchesSelector(el, selector)) ?? null;
  }
  querySelectorAll(selector) {
    return this._descendants().filter((el) => matchesSelector(el, selector));
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  matches(selector) {
    return matchesSelector(this, selector);
  }
}

export class FakeDocument extends EventTargetStub {
  constructor() {
    super();
    this._elements = [];
    this._byId = new Map();
    this.hidden = false;
    this.fullscreenElement = null;
    this.webkitFullscreenElement = null;
    this.documentElement = new FakeElement('html', { ownerDocument: this });
    this.body = new FakeElement('body', { ownerDocument: this });
    this._register(this.documentElement);
    this._register(this.body);
  }
  _register(el) {
    if (!this._elements.includes(el)) this._elements.push(el);
    if (el.id) this._byId.set(el.id, el);
  }
  _registerTree(el) {
    this._register(el);
    for (const child of el.children) this._registerTree(child);
  }
  createElement(tag, opts = {}) {
    const el = new FakeElement(tag, { ...opts, ownerDocument: this });
    this._register(el);
    return el;
  }
  appendChild(child) {
    this.body.appendChild(child);
    return child;
  }
  getElementById(id) {
    return this._byId.get(id) ?? null;
  }
  querySelector(selector) {
    return this._elements.find((el) => matchesSelector(el, selector)) ?? null;
  }
  querySelectorAll(selector) {
    return this._elements.filter((el) => matchesSelector(el, selector));
  }
}

export function pointerEvent(type, { pointerType = 'touch', pointerId = 1, clientX = 0, clientY = 0, target } = {}) {
  const evt = {
    type,
    pointerType,
    pointerId,
    clientX,
    clientY,
    button: 0,
    buttons: 1,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
    stopImmediatePropagation() {
      this.propagationStopped = true;
    },
  };
  if (target !== undefined) evt.target = target;
  return evt;
}

export function event(type, props = {}) {
  return {
    type,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    ...props,
  };
}
