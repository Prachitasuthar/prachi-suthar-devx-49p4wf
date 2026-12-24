// @ts-nocheck Plain JavaScript, without the type notes that the Horizon setup asks for.
/**
 * <loomhaus-product> runs a product form. The featured product section and the
 * quick view share it: each part is optional, so both use the same variant logic.
 */
class LoomhausProduct extends HTMLElement {
  connectedCallback() {
    this.variants = JSON.parse(this.querySelector('[data-variants]').textContent);
    this.form = this.querySelector('[data-product-form]');
    this.quantity = 1;
    this.form.addEventListener('change', this.#onChange);
    this.form.addEventListener('submit', this.#onSubmit);
    this.addEventListener('click', this.#onClick);
    window.addEventListener('pageshow', this.#onPageShow);
    this.#updateAvailability();
    this.#preloadMedia();
    this.#listenForSwipe();
  }

  disconnectedCallback() {
    this.mediaObserver?.disconnect();
    window.removeEventListener('pageshow', this.#onPageShow);
  }

  /**
   * Hidden photos are lazy, so they would only download after a click. Loading
   * them once the product is on screen keeps the first page load light and
   * makes every thumbnail, arrow and colour switch instant.
   */
  #preloadMedia() {
    this.mediaObserver = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      this.mediaObserver.disconnect();
      for (const image of this.querySelectorAll('[data-media] img')) image.loading = 'eager';
    });
    this.mediaObserver.observe(this);
  }

  /** Phones show dots instead of arrows, so a sideways swipe changes the photo too. */
  #listenForSwipe() {
    const gallery = this.querySelector('.lh-gallery__main');
    if (!gallery) return;
    let start = null;
    gallery.addEventListener('touchstart', ({ touches }) => (start = touches.length === 1 ? touches[0] : null), { passive: true });
    gallery.addEventListener('touchend', ({ changedTouches: [end] }) => {
      if (!start) return;
      const x = end.clientX - start.clientX;
      const y = end.clientY - start.clientY;
      start = null;
      if (Math.abs(x) > 40 && Math.abs(x) > Math.abs(y)) this.#slide(x < 0 ? 1 : -1);
    });
  }

  /** Chosen values in option order. A dropdown that is still empty gives "". */
  get selection() {
    const values = [];
    for (const input of this.form.querySelectorAll('input[data-option]:checked, select[data-option]')) {
      values[input.dataset.option - 1] = input.value;
    }
    return values;
  }

  get variant() {
    const selection = this.selection;
    return this.variants.find((variant) => variant.options.every((value, index) => value === selection[index]));
  }

  /** The best match while a dropdown is empty, so the image and price can follow the colour. */
  get previewVariant() {
    const selection = this.selection;
    return this.variant || this.variants.find((variant) => variant.options.every((value, index) => !selection[index] || value === selection[index]));
  }

  #onChange = (event) => {
    if (!event.target.matches('[data-option]')) return;
    this.#showSelection();
    if (this.hasAttribute('data-update-url')) this.#updateUrl();
  };

  /** On the product page a refresh or a shared link opens the chosen variant. */
  #updateUrl() {
    if (!this.variant) return;
    const url = new URL(window.location.href);
    url.searchParams.set('variant', this.variant.id);
    window.history.replaceState(window.history.state, '', url);
  }

  /**
   * After Back (for example from checkout) the browser puts the shopper's old
   * choice back without a change event, so the rest of the page has to follow.
   */
  #onPageShow = () => {
    const inputs = [...this.form.querySelectorAll('input[data-option]')];
    if (inputs.some((input) => input.checked !== input.defaultChecked)) this.#showSelection();
  };

  /** Makes the label, price, photo and buttons match the chosen options. */
  #showSelection() {
    for (const label of this.querySelectorAll('[data-selected-value]')) {
      label.textContent = label.closest('fieldset').querySelector('input:checked')?.value ?? '';
    }
    this.#showError('');
    this.#updateAvailability();

    const variant = this.previewVariant;
    if (!variant) return;
    this.#updatePrices(variant);
    if (variant.mediaId) this.#showMedia(variant.mediaId);
  }

  #updatePrices(variant) {
    this.#setText('[data-price]', variant.price);
    this.#setText('[data-compare]', variant.compareAt);
    this.#setText('[data-save-percent]', variant.savePercent);
    for (const element of this.querySelectorAll('[data-compare], [data-save]')) element.hidden = !variant.compareAt;
    this.querySelectorAll('[data-offer-price]').forEach((element, index) => {
      element.textContent = variant.offers[index];
    });
  }

  /** Reflects stock: the button, the buy now link, and sizes sold out in the chosen colour. */
  #updateAvailability() {
    const selection = this.selection;
    const isComplete = this.form.querySelectorAll('[data-option]').length > 0 && selection.every(Boolean);
    const variant = this.variant;
    const soldOut = isComplete && !variant?.available;

    const add = this.querySelector('[data-add]');
    add.disabled = soldOut;
    this.#setText('[data-add-label]', soldOut ? add.dataset.soldOut : add.dataset.label);

    for (const control of this.form.querySelectorAll('input[data-option], select[data-option] option[value]:not([value=""])')) {
      const position = (control.dataset.option || control.parentElement.dataset.option) - 1;
      const canBuy = this.variants.some(
        (candidate) =>
          candidate.available &&
          candidate.options.every((value, index) => (index === position ? value === control.value : !selection[index] || value === selection[index]))
      );
      if (control.matches('option')) control.disabled = !canBuy;
      else control.parentElement.classList.toggle('is-sold-out', !canBuy);
      // Sold out sizes cannot be clicked. Colours can, or a shopper could get stuck on one.
      if (control.closest('.lh-pill')) control.disabled = !canBuy;
    }

    const buyNow = this.querySelector('[data-buy-now]');
    if (!buyNow) return;
    if (variant?.available) {
      buyNow.href = `${buyNow.dataset.base}/${variant.id}:${this.quantity}`;
      buyNow.removeAttribute('aria-disabled');
    } else {
      buyNow.removeAttribute('href');
      buyNow.setAttribute('aria-disabled', 'true');
    }
  }

  #onSubmit = async (event) => {
    event.preventDefault();
    const add = this.querySelector('[data-add]');
    const variant = this.variant;
    if (!variant) {
      this.#showError(add.dataset.choose);
      this.form.querySelector('select[data-option]:invalid')?.focus();
      return;
    }

    this.#showError('');
    add.disabled = true;
    try {
      const cart = document.querySelector('loomhaus-cart');
      await cart.add({ id: variant.id, quantity: this.quantity, trigger: variant.trigger });
      this.dispatchEvent(new CustomEvent('loomhaus:added', { bubbles: true }));
    } catch (error) {
      this.#showError(error.message);
    } finally {
      this.#updateAvailability();
    }
  };

  #onClick = (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.quantityStep) this.#setQuantity(this.quantity + Number(button.dataset.quantityStep));
    if (button.dataset.thumb) this.#showMedia(button.dataset.thumb);
    if (button.dataset.slide) this.#slide(Number(button.dataset.slide));
    if (button.dataset.copy) this.#copy(button);
  };

  #setQuantity(quantity) {
    this.quantity = Math.max(1, quantity);
    this.querySelector('[data-quantity-step="-1"]').disabled = this.quantity === 1;
    this.#setText('[data-quantity]', String(this.quantity).padStart(2, '0'));
    this.#updateAvailability();
  }

  #showMedia(id) {
    const target = this.querySelector(`[data-media="${id}"]`);
    if (!target) return;
    for (const slide of this.querySelectorAll('[data-media]')) slide.hidden = slide !== target;
    for (const thumb of this.querySelectorAll('[data-thumb]')) {
      const isCurrent = thumb.dataset.thumb === String(id);
      if (!isCurrent) {
        thumb.removeAttribute('aria-current');
        continue;
      }
      thumb.setAttribute('aria-current', 'true');
      // Scroll the strip only. scrollIntoView could also move the page.
      const strip = thumb.parentElement;
      strip.scrollTo({ left: thumb.offsetLeft - (strip.clientWidth - thumb.offsetWidth) / 2, behavior: 'smooth' });
    }
  }

  #slide(direction) {
    const slides = [...this.querySelectorAll('[data-media]')];
    const current = slides.findIndex((slide) => !slide.hidden);
    this.#showMedia(slides[(current + direction + slides.length) % slides.length].dataset.media);
  }

  async #copy(button) {
    const status = this.querySelector('[data-copy-status]');
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      status.textContent = `Code ${button.dataset.copy} copied`;
      button.classList.add('is-copied');
      setTimeout(() => button.classList.remove('is-copied'), 2000);
    } catch {
      status.textContent = `Copying is blocked. The code is ${button.dataset.copy}`;
    }
  }

  #setText(selector, text) {
    const element = this.querySelector(selector);
    if (element) element.textContent = text ?? '';
  }

  #showError(message) {
    const error = this.querySelector('[data-error]');
    error.textContent = message;
    error.hidden = !message;
  }
}

/**
 * <loomhaus-quick-view> holds one dialog for the whole page. A hotspot click
 * loads that product's markup through the Section Rendering API and caches it.
 */
class LoomhausQuickView extends HTMLElement {
  #cache = new Map();

  connectedCallback() {
    this.dialog = this.querySelector('dialog');
    this.panel = this.querySelector('[data-quick-panel]');
    this.addEventListener('click', this.#onClick);
    this.addEventListener('loomhaus:added', () => this.dialog.close());
    this.dialog.addEventListener('close', () => {
      // After an add, the cart drawer is already open and still needs the lock.
      if (!document.querySelector('dialog.lh-cart[open]')) document.documentElement.removeAttribute('scroll-lock');
    });
    document.addEventListener('click', this.#onDocumentClick);
  }

  disconnectedCallback() {
    document.removeEventListener('click', this.#onDocumentClick);
  }

  async open(url) {
    let html = this.#cache.get(url);
    if (!html) {
      const response = await fetch(`${url}${url.includes('?') ? '&' : '?'}section_id=${this.dataset.section}`);
      if (!response.ok) throw new Error(`Quick view failed: ${response.status}`);
      const parsed = new DOMParser().parseFromString(await response.text(), 'text/html');
      html = parsed.querySelector('[data-quick-panel]').innerHTML;
      this.#cache.set(url, html);
    }
    this.panel.innerHTML = html;
    this.dialog.showModal();
    document.documentElement.setAttribute('scroll-lock', '');
  }

  #onClick = (event) => {
    if (event.target === this.dialog || event.target.closest('[data-close]')) this.dialog.close();
  };

  #onDocumentClick = async (event) => {
    const hotspot = event.target.closest('[data-quick-view]');
    if (!hotspot || hotspot.getAttribute('aria-busy') === 'true') return;
    hotspot.setAttribute('aria-busy', 'true');
    try {
      await this.open(hotspot.dataset.quickView);
    } catch {
      // The product page offers the same choices, so the shopper is not stuck.
      window.location.href = hotspot.dataset.quickView;
    } finally {
      hotspot.removeAttribute('aria-busy');
    }
  };
}

customElements.define('loomhaus-product', LoomhausProduct);
customElements.define('loomhaus-quick-view', LoomhausQuickView);
