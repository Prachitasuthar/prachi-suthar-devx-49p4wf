// @ts-nocheck Plain JavaScript, without the type notes that the Horizon setup asks for.
/**
 * Loomhaus cart drawer.
 *
 * The server owns the markup: each Cart AJAX request also asks for the drawer
 * section, and the returned HTML replaces the panel. Nothing is built by hand
 * here, so prices and text always match what Shopify calculated.
 *
 * Auto-add rule (set in Theme settings > Loomhaus cart rule):
 *  - Adding a matching variant adds the rule product in the same request.
 *  - When the last matching line leaves the cart, the auto-added line goes too.
 *  - A shopper may remove the auto-added line alone. It only comes back when
 *    another matching variant is added.
 */
class LoomhausCart extends HTMLElement {
  /** Requests run one after another, so fast clicks cannot overwrite each other. */
  #queue = Promise.resolve();

  connectedCallback() {
    this.dialog = this.querySelector('dialog');
    this.addEventListener('click', this.#onClick);
    this.dialog.addEventListener('close', () => document.documentElement.removeAttribute('scroll-lock'));
    document.addEventListener('click', this.#onDocumentClick);
    document.addEventListener('shopify:cart:lines-update', this.#onThemeCartUpdate);
    window.addEventListener('pageshow', this.#onPageShow);
  }

  disconnectedCallback() {
    document.removeEventListener('click', this.#onDocumentClick);
    document.removeEventListener('shopify:cart:lines-update', this.#onThemeCartUpdate);
    window.removeEventListener('pageshow', this.#onPageShow);
  }

  get lines() {
    return [...this.querySelectorAll('[data-key]')];
  }

  open() {
    if (this.dialog.open) return;
    this.dialog.showModal();
    document.documentElement.setAttribute('scroll-lock', '');
  }

  /**
   * Adds a variant and opens the drawer.
   * @param {{ id: number, quantity: number, trigger: boolean }} item
   */
  add({ id, quantity, trigger }) {
    return this.#enqueue(async () => {
      const items = [{ id, quantity }];
      if (trigger && this.#canAutoAdd()) items.push(this.#autoItem());
      await this.#request('cart/add.js', { items });
      this.open();
    });
  }

  /** Sets a line's quantity. Zero removes it. */
  change(key, quantity) {
    return this.#enqueue(() => {
      const updates = { [key]: quantity };
      const auto = this.lines.find((line) => 'auto' in line.dataset);
      const triggers = this.lines.filter((line) => 'trigger' in line.dataset);
      const removesLastTrigger = quantity === 0 && triggers.length === 1 && triggers[0].dataset.key === key;
      if (auto && removesLastTrigger) updates[auto.dataset.key] = 0;
      return this.#request('cart/update.js', { updates });
    });
  }

  #canAutoAdd() {
    return Boolean(this.dataset.ruleVariant) && !this.lines.some((line) => 'auto' in line.dataset);
  }

  #autoItem() {
    // Properties that start with an underscore are hidden from the shopper at checkout.
    return { id: Number(this.dataset.ruleVariant), quantity: 1, properties: { _auto_added: 'true' } };
  }

  #enqueue(task) {
    const result = this.#queue.then(task);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #request(path, body) {
    this.setAttribute('aria-busy', 'true');
    try {
      const response = await fetch(this.dataset.root + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ ...body, sections: [this.dataset.section], sections_url: window.location.pathname }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.description || data.message || 'Something went wrong. Please try again.');
      this.#render(data.sections[this.dataset.section]);
    } finally {
      this.removeAttribute('aria-busy');
    }
  }

  /** Re-reads the drawer from the server, for changes made outside it. */
  async #refresh() {
    const response = await fetch(`${this.dataset.root}?section_id=${this.dataset.section}`);
    if (response.ok) this.#render(await response.text());
  }

  #render(html) {
    const next = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-cart-panel]');
    if (!next) return;

    // Remember the focused control, because its element is about to be replaced.
    const active = this.contains(document.activeElement) ? document.activeElement : null;
    const key = active?.closest('[data-key]')?.dataset.key;
    const step = active?.dataset.step;

    this.querySelector('[data-cart-panel]').replaceWith(next);

    if (active && this.dialog.open) {
      const line = this.lines.find((item) => item.dataset.key === key);
      (line?.querySelector(`[data-step="${step}"]`) || this.querySelector('[data-close]')).focus();
    }

    for (const badge of document.querySelectorAll('[data-cart-count]')) {
      badge.textContent = next.dataset.count;
      badge.hidden = next.dataset.count === '0';
    }
  }

  #showError(message) {
    const error = this.querySelector('[data-cart-error]');
    error.textContent = message;
    error.hidden = false;
  }

  #onClick = (event) => {
    // The dialog fills the screen area it covers, so a click on the element itself is the backdrop.
    if (event.target === this.dialog || event.target.closest('[data-close]')) {
      this.dialog.close();
      return;
    }

    const button = event.target.closest('[data-step], [data-remove]');
    if (!button) return;
    const line = button.closest('[data-key]');
    const quantity = 'remove' in button.dataset ? 0 : Number(line.dataset.quantity) + Number(button.dataset.step);
    this.change(line.dataset.key, Math.max(0, quantity)).catch((error) => this.#showError(error.message));
  };

  #onDocumentClick = (event) => {
    if (!event.target.closest('[data-cart-open]')) return;
    event.preventDefault();
    this.open();
  };

  /**
   * Horizon's own product and cart pages announce their changes with this event.
   * Following it keeps the count, the drawer and the auto-add rule right there too.
   */
  #onThemeCartUpdate = (event) => {
    this.#enqueue(async () => {
      await event.promise;
      await this.#refresh();

      const hasTrigger = this.lines.some((line) => 'trigger' in line.dataset);
      const auto = this.lines.find((line) => 'auto' in line.dataset);
      if (event.action === 'add') {
        if (hasTrigger && this.#canAutoAdd()) await this.#request('cart/add.js', { items: [this.#autoItem()] });
        this.open();
      } else if (auto && !hasTrigger) {
        await this.#request('cart/update.js', { updates: { [auto.dataset.key]: 0 } });
      }
    }).catch(() => {});
  };

  /** The browser's back button can restore an old page, for example after checkout. */
  #onPageShow = (event) => {
    if (event.persisted) this.#enqueue(() => this.#refresh()).catch(() => {});
  };
}

customElements.define('loomhaus-cart', LoomhausCart);
