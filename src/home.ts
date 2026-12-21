export function homeHeroMarkup(): string {
  const images = [
    { file: "home-residence.jpg", position: "67%", height: 933 },
    { file: "home-neighborhood.jpg", position: "50%", height: 786 },
    { file: "home-exterior.jpg", position: "60%", height: 933 },
  ];
  const image = images[Math.floor(Math.random() * images.length)]!;
  return `<section class="home-intro" aria-labelledby="home-title">
    <div class="home-intro-copy">
      <h1 id="home-title" class="home-inventory-heading" aria-describedby="home-inventory-note"><span class="home-title-lead"><span class="home-inventory-total" data-loaded-count data-user-content>0</span> <span class="home-inventory-label" data-home-listing-label data-i18n="properties,">properties,</span></span> <em class="home-title-ending">without borders</em></h1>
      <p id="home-inventory-note" class="home-inventory-note">Active listings loaded from the network.</p>
      <div id="home-search-slot" class="home-intro-search"></div>
      <a class="home-explore-link" href="#home-listings">Explore the listings <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><path d="M12 4v16m-7-7 7 7 7-7"/></svg></a>
    </div>
    <div class="home-intro-art">
      <img class="home-architecture" src="/assets/images/${image.file}" style="--hero-image-position: ${image.position}" alt="" width="1400" height="${image.height}" decoding="async" fetchpriority="high">
      <svg class="home-dream-doodles" viewBox="0 0 640 640" fill="none" aria-hidden="true" focusable="false">
        <g stroke="#bb7241" stroke-width="2.5" stroke-linecap="round">
          <circle cx="510" cy="100" r="24"/><path d="M510 58v-12m0 108v-12m42-42h12m-108 0h12m72-30 9-9m-78 78 9-9m60 0 9 9m-78-78 9 9"/>
          <path d="M84 463c-56 7-70 49-41 61 39 16 77-46 51-65-30-21-66 37-45 82 24 53 99 57 164 30" stroke-dasharray="3 8"/>
          <path d="m204 560 16 8-8 17"/>
        </g>
      </svg>
      <span class="home-dream-note"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><path d="m3 11 9-8 9 8M5 9v12h14V9M12 17s-4-2.5-4-4.5a2 2 0 0 1 4-.5 2 2 0 0 1 4 .5c0 2-4 4.5-4 4.5Z"/></svg><span>Room for your next chapter.</span></span>
    </div>
  </section>`;
}

const counts = new WeakMap<
  HTMLElement,
  {
    value: number;
    target: number;
    locale: string;
    frame: number;
    pulse?: Animation;
  }
>();

export function renderHomeCount(
  root: HTMLElement,
  total: number,
  locale: string,
): void {
  let state = counts.get(root);
  if (!state) {
    state = { value: 0, target: 0, locale, frame: 0 };
    counts.set(root, state);
  }
  state.locale = locale;
  // Expose the exact total to assistive technology while the visual count eases.
  root.setAttribute("aria-label", total.toLocaleString(locale));
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (state.target === total && !reducedMotion.matches) {
    root.textContent = Math.round(state.value).toLocaleString(locale);
    return;
  }
  cancelAnimationFrame(state.frame);
  state.pulse?.cancel();
  state.target = total;
  if (reducedMotion.matches || state.value === total) {
    state.value = total;
    root.textContent = total.toLocaleString(locale);
    delete root.dataset.countAnimating;
    return;
  }

  const from = state.value;
  const started = performance.now();
  const current = state;
  root.dataset.countAnimating = "true";
  state.pulse = root.animate(
    [
      { transform: "translateY(8px)", opacity: 0.45, filter: "blur(2px)" },
      { transform: "translateY(0)", opacity: 1, filter: "blur(0)" },
    ],
    { duration: 480, easing: "cubic-bezier(.16, 1, .3, 1)" },
  );
  const tick = (now: number) => {
    if (!root.isConnected) {
      current.pulse?.cancel();
      delete root.dataset.countAnimating;
      return;
    }
    const progress = reducedMotion.matches
      ? 1
      : Math.min(1, (now - started) / 850);
    current.value = from + (total - from) * (1 - (1 - progress) ** 3);
    root.textContent = Math.round(current.value).toLocaleString(current.locale);
    if (progress < 1) current.frame = requestAnimationFrame(tick);
    else {
      current.value = total;
      current.frame = 0;
      current.pulse?.cancel();
      delete root.dataset.countAnimating;
    }
  };
  state.frame = requestAnimationFrame(tick);
}
