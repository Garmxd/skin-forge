/**
 * Lightweight GooeyNav (vanilla) — sliding pill + droplet particles
 */
(function (global) {
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function createGooeyNav(root, options) {
    const opts = Object.assign({
      animationTime: 600,
      particleCount: 12,
      spread: 48,
      timeVariance: 280,
      onChange: null
    }, options || {});

    const stage = root.querySelector('.gooey-nav__stage');
    const list = root.querySelector('.gooey-nav__list');
    const buttons = Array.from(list.querySelectorAll('[data-tab]'));
    if (!stage || !list || !buttons.length) return null;

    let fx = root.querySelector('.gooey-nav__fx');
    if (!fx) {
      fx = document.createElement('div');
      fx.className = 'gooey-nav__fx';
      stage.insertBefore(fx, list);
    }
    let pill = fx.querySelector('.gooey-nav__pill');
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'gooey-nav__pill';
      fx.appendChild(pill);
    }
    let layer = fx.querySelector('.gooey-nav__particles');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'gooey-nav__particles';
      fx.appendChild(layer);
    }

    let activeIndex = Math.max(0, buttons.findIndex(b => b.classList.contains('is-active')));
    if (activeIndex < 0) activeIndex = 0;
    let animating = false;

    function measure(index) {
      const btn = buttons[index];
      const s = stage.getBoundingClientRect();
      const r = btn.getBoundingClientRect();
      return {
        x: r.left - s.left,
        y: r.top - s.top,
        w: r.width,
        h: r.height
      };
    }

    function setPill(box, withTransition) {
      if (!withTransition) pill.style.transition = 'none';
      else pill.style.transition = '';
      pill.style.width = box.w + 'px';
      pill.style.height = box.h + 'px';
      pill.style.transform = `translate(${box.x}px, ${box.y}px)`;
      if (!withTransition) {
        // force reflow then restore transition
        void pill.offsetWidth;
        pill.style.transition = '';
      }
    }

    function placeInitial() {
      setPill(measure(activeIndex), false);
      buttons.forEach((b, i) => {
        b.classList.toggle('is-active', i === activeIndex);
        b.setAttribute('aria-current', i === activeIndex ? 'page' : 'false');
      });
    }

    function spawnParticles(fromBox, toBox) {
      layer.innerHTML = '';
      const count = opts.particleCount;
      const cx0 = fromBox.x + fromBox.w / 2;
      const cy0 = fromBox.y + fromBox.h / 2;
      const cx1 = toBox.x + toBox.w / 2;
      const cy1 = toBox.y + toBox.h / 2;

      for (let i = 0; i < count; i++) {
        const el = document.createElement('span');
        el.className = 'gooey-nav__drop';
        const size = 6 + Math.random() * 10;
        el.style.width = size + 'px';
        el.style.height = size + 'px';
        const angle = Math.random() * Math.PI * 2;
        const dist = opts.spread * (0.35 + Math.random() * 0.9);
        const midX = (cx0 + cx1) / 2 + Math.cos(angle) * dist;
        const midY = (cy0 + cy1) / 2 + Math.sin(angle) * dist - 8;
        const delay = Math.random() * opts.timeVariance;
        const dur = opts.animationTime * (0.7 + Math.random() * 0.45);
        el.style.setProperty('--x0', cx0 + 'px');
        el.style.setProperty('--y0', cy0 + 'px');
        el.style.setProperty('--x1', midX + 'px');
        el.style.setProperty('--y1', midY + 'px');
        el.style.setProperty('--x2', cx1 + 'px');
        el.style.setProperty('--y2', cy1 + 'px');
        el.style.setProperty('--delay', delay + 'ms');
        el.style.setProperty('--dur', dur + 'ms');
        layer.appendChild(el);
      }
      // cleanup after animation
      clearTimeout(spawnParticles._t);
      spawnParticles._t = setTimeout(() => { layer.innerHTML = ''; }, opts.animationTime + opts.timeVariance + 200);
    }

    function go(index, fireChange) {
      index = clamp(index, 0, buttons.length - 1);
      if (index === activeIndex && !animating) {
        placeInitial();
        return;
      }
      const from = measure(activeIndex);
      const to = measure(index);
      activeIndex = index;
      buttons.forEach((b, i) => {
        b.classList.toggle('is-active', i === index);
        b.setAttribute('aria-current', i === index ? 'page' : 'false');
      });
      spawnParticles(from, to);
      setPill(to, true);
      // soft scale wobble
      pill.classList.remove('gooey-nav__pill--wobble');
      void pill.offsetWidth;
      pill.classList.add('gooey-nav__pill--wobble');
      if (fireChange !== false && typeof opts.onChange === 'function') {
        const tab = buttons[index].dataset.tab;
        opts.onChange(index, tab, buttons[index]);
      }
    }

    buttons.forEach((btn, i) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        go(i, true);
      });
    });

    const ro = new ResizeObserver(() => placeInitial());
    ro.observe(stage);
    placeInitial();
    document.fonts?.ready?.then(() => placeInitial());

    return {
      goToTab(tabName) {
        const i = buttons.findIndex(b => b.dataset.tab === tabName);
        if (i >= 0) go(i, false);
      },
      goToIndex(i) { go(i, true); },
      refresh() { placeInitial(); },
      destroy() { ro.disconnect(); }
    };
  }

  global.createGooeyNav = createGooeyNav;
})(window);
