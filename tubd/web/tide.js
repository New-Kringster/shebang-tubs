import { drawMascot } from './tubbie.js';

/** Where the water is in each overview drawn, for the night scene over it. @type {WeakMap<HTMLElement, { width: number, height: number, size: number, at: (x: number) => number }>} */
export const waterlines = new WeakMap();

// The wave and its cutouts follow the measured panel, including during resize.
/** @param {HTMLElement} root @param {number|null} value @param {number} [severity] */
export function drawSea(root, value, severity) {
  const $ = (/** @type {string} */ selector) => /** @type {HTMLElement} */ (root.querySelector(selector));
  const machine = value !== null;
  const state = value === null ? 3 : severity ?? (value >= 0.85 ? 2 : value >= 0.6 ? 1 : 0);

  const box = $('.tide-sea'),
    bounds = box.getBoundingClientRect();
  const { width: w, height: h } = bounds,
    H = $('#water').getBoundingClientRect().height;
  if (!w || !H) return;
  const mobile = getComputedStyle($('.center')).display === 'contents';
  const gap = parseFloat(getComputedStyle(root).columnGap);
  const tubsPanel = $('.tubs'),
    card = tubsPanel.getBoundingClientRect();
  const radius = parseFloat(getComputedStyle(tubsPanel).borderTopLeftRadius);
  const R = mobile ? parseFloat(getComputedStyle(box).borderTopLeftRadius) : radius;
  /** @param {number} r @param {number} x @param {number} y */
  const arc = (r, x, y, sweep = 1) => `A${r} ${r} 0 0 ${sweep} ${x} ${y}`;
  let outline = `M0 ${R} ${arc(R, R, 0)} H${w - R} ${arc(R, w, R)}`;
  if (mobile) {
    outline += ` V${h - R} ${arc(R, w - R, h)}`;
  } else {
    // Offset the Tubs corner by the grid gap, keeping the same circle center.
    const left = card.left - bounds.left,
      top = card.top - bounds.top;
    const step = left - gap,
      shelf = top - gap;
    outline += ` V${shelf - R} ${arc(R, w - R, shelf)} H${left + radius}
    ${arc(radius + gap, step, top + radius, 0)} V${h - R} ${arc(R, step - R, h)}`;
  }
  // Join the circular cutout to the straight edge with two tangent arcs.
  const info = $('.help'),
    cx = info.offsetWidth / 2,
    cy = info.offsetTop;
  const r = cx + gap;
  outline += ` H${R} ${arc(R, 0, h - R)} V${cy + r + cx} ${arc(cx, cx, cy + r)}
    ${arc(r, cx, cy - r, 0)} ${arc(cx, 0, cy - r - cx)} Z`;
  box.style.clipPath = 'path("' + outline.replace(/\s+/g, ' ') + '")';
  const water = $('#water'),
    dolphin = $('#tubbie');
  const stress = value ?? 0,
    critical = state === 2,
    cap = $('#cap');
  const level = H * (critical ? 0.48 : 0.744 - 0.248 * (stress - 0.46));
  const size = Math.min(w * 0.434, H * 0.634);
  const previous = Number(water.dataset.level);
  water.dataset.level = String(level);
  const reading = $('.status').getBoundingClientRect();
  const clearance = reading.bottom - box.getBoundingClientRect().top + 13;
  /** @param {number} x */
  const surface = (x, layer = 0) => {
    if (critical) {
      // The left edge rises through the notch. A trough clears the status label.
      const edge = Math.max(0, 1 - x / 0.087);
      const t = Math.max(0, Math.min(1, (x - 0.28) / 0.31));
      const trough = (1 - t * t * (3 - 2 * t)) * (1 - 0.49 * edge * edge);
      const ripple =
        0.025 * Math.sin(5 * Math.PI * (x - 0.54) + layer * 0.28) + 0.009 * Math.sin(10 * Math.PI * (x - 0.54) - layer * 0.21);
      return level + trough * (clearance + H * 0.035 - level) + H * ripple;
    }
    const t = Math.max(0, Math.min(1, (x - 0.2) / 0.51)),
      blend = t * t * (3 - 2 * t);
    const y = H * 0.826 * (1 - blend) + level * blend;
    const a = (x - 0.74) * Math.PI;
    const amplitude = Math.cos(Math.PI * Math.min(1, Math.max(0, (x - 0.39) / 0.31)));
    return (
      y +
      amplitude *
        (machine ? 1 : 0.16) *
        H *
        (0.03 * Math.sin(5 * a + layer * 0.28) + 0.011 * Math.sin(9 * a - layer * 0.23) + 0.014 * Math.sin(2 * a + layer * 0.16))
    );
  };
  waterlines.set(root, { width: w, height: H, size, at: (x) => surface(x / w) });
  // Register the upturned nose and the detached brim to separate points on the crest.
  const restingTop = level + size * (0.15 - 100 / 106);
  const nose = 0.546,
    hat = 0.78;
  dolphin.style.width = cap.style.width = size + 'px';
  dolphin.style.left = (critical ? w * nose + (size * 15) / 106 : w * 0.74) + 'px';
  dolphin.style.top = (critical ? surface(nose) - (size * 19.5) / 106 : restingTop) + 'px';
  dolphin.dataset.state = String(state);
  dolphin.setAttribute(
    'aria-label',
    critical ? 'Tubbie submerged, mouth open above the waves and sailor hat drifting away' : 'Tubbie the dolphin in a sailor hat',
  );
  drawMascot(root, state, size);
  cap.style.left = (critical ? w * hat + (size * 6) / 106 : w * 0.74) + 'px';
  cap.style.top = (critical ? surface(hat) - (size * 25) / 106 : restingTop) + 'px';
  /** @param {number} layer */
  const curve = (layer, offset = 0, from = 0, to = 1) => {
    let d = '';
    const steps = Math.ceil(130 * (to - from));
    for (let k = 0; k <= steps; k++) {
      const x = from + ((to - from) * k) / steps;
      d += (k ? 'L' : 'M') + (w * x).toFixed(1) + ' ' + (surface(x, layer) + offset).toFixed(1);
    }
    return d;
  };
  const line = curve(0),
    close = 'V' + H + 'H0Z';
  // The same waterline hides the swimmers and paints the foam, including mid-rise.
  $('.swimmers').style.clipPath = 'path("' + line + 'V0H0Z")';
  const scale = Math.max(2.6, w / 158);
  let art = `<defs>
  <linearGradient id="depth" x1="0" x2="0" y1="0" y2="1">
   <stop stop-color="#4fdcff"/><stop offset=".24" stop-color="#0a86d8"/><stop offset=".65" stop-color="#0a3560"/><stop offset="1" stop-color="#020407"/>
  </linearGradient>
  <linearGradient id="surf" x1="0" x2="1" y1="0" y2="0">
   <stop stop-color="#5cc4ff"/><stop offset=".35" stop-color="#edfafe"/><stop offset=".6" stop-color="#7aecff"/><stop offset=".87" stop-color="#ecffff"/><stop offset="1" stop-color="#5fd4ff"/>
  </linearGradient>
  <clipPath id="under"><path d="${line + close}"/></clipPath>
  <pattern id="foam" patternUnits="userSpaceOnUse" width="${scale}" height="${scale}">
   <circle fill="#8fe9ff" cx="${scale / 2}" cy="${scale / 2}" r="${scale * 0.29}"/>
  </pattern>
 </defs>`;
  if (machine) {
    // The little duck that floats in Tubbie's bathtub on the sign-in screen.
    const x = critical ? 0.425 : w < 396 ? 0.424 : 0.436,
      duck = Math.min(1.02, w / 620);
    art += `<g id="duck" transform="translate(${x * w} ${surface(x) + (critical ? -1 : 1) * duck})"><g transform="scale(${duck}) rotate(${critical ? -24 : -12})">
   <path fill="#ffd15b" d="M-19 -16 Q-12 -11 0 -14 C-9 -30 15 -36 17 -22 Q19 -13 12 -12 Q19 1 3 3 Q-17 5 -19 -16"/>
   <path fill="#fe8e3e" d="M14 -21 Q23 -22 23 -19 Q20 -16 14 -17Z"/>
   <circle cx="10" cy="-23" r="1.9" fill="#24252a"/>
   <path fill="#efa445" d="M-12 -10 Q-3 -15 3 -8 Q-4 -2 -12 -10"/>
  </g></g>`;
    // Keep glints away from the beak and the sweat drop on every aspect ratio.
    const bubbles = critical
      ? [
          [0.567, 0.286, 0.011],
          [0.6, 0.33, 0.007],
          [0.552, 0.378, 0.005],
          [0.497, 0.279, 0.006],
        ]
      : [
          [0.942, 0.134, 0.012],
          [0.965, 0.216, 0.007],
          [0.947, 0.294, 0.005],
          [0.495, 0.107, 0.011],
          [0.453, 0.182, 0.006],
          [0.484, 0.262, 0.007],
        ];
    for (const [x, dy, r] of bubbles) {
      const cy = surface(x) - Math.min(H, size * 1.65) * dy;
      if (cy < 90) continue;
      const radius = Math.max(2, Math.min(w, 640) * r);
      art += `<g transform="translate(${x * w} ${cy})"><g class="rising"><circle r="${radius}" fill="#90dafa" fill-opacity=".08" stroke="#b3e9fb" stroke-opacity=".65" stroke-width="1.25"/><circle cx="${-0.35 * radius}" cy="${-0.42 * radius}" r="${radius * 0.21}" fill="white"/></g></g>`;
    }
  }

  art += `<g clip-path="url(#under)" opacity="${machine ? 1 : 0.48}">
  <path d="${line + close}" fill="url(#depth)"/>
  <path d="${curve(-4, H * 0.072) + close}" fill="#062a52" opacity=".5"/>
  <path d="${curve(6, H * 0.076) + close}" fill="#03152b" opacity=".62"/>
  <path d="${line + close}" fill="url(#foam)" opacity=".43"/>`;
  for (let j = 1; j <= 16; j++) {
    const d = curve(j * 0.72, H * 0.013 * j);
    art +=
      '<path d="' +
      d +
      '" fill="none" stroke="url(#surf)" stroke-width="' +
      (j < 3 ? 1.5 : 1) +
      '" opacity="' +
      (0.72 * Math.exp(-j * 0.17)).toFixed(3) +
      '"/>';
  }
  // The waterline is the brightest thing on the page: its light spills over both sides.
  art += `</g><path class="bloom" d="${line}" fill="none" stroke="#38c8ff" stroke-width="${scale * 3}"/>`;
  art +=
    '<path d="' +
    line +
    '" fill="none" stroke="url(#surf)" stroke-width="' +
    scale * 0.78 +
    '" stroke-linecap="round" stroke-dasharray="0 ' +
    scale +
    '"/>';
  if (machine) {
    for (const [start, end] of critical
      ? [
          [0.31, 0.351],
          [0.499, 0.543],
          [0.607, 0.633],
          [0.72, 0.75],
          [0.91, 0.95],
        ]
      : [
          [0.37, 0.403],
          [0.466, 0.496],
          [0.538, 0.626],
          [0.79, 0.83],
          [0.854, 0.89],
        ]) {
      art +=
        '<path class="glint" d="' +
        curve(0, 1, start, end) +
        '" fill="none" stroke="#e6fbff" stroke-width="' +
        scale +
        '" stroke-linecap="round"/>';
    }
  }
  // Only tween matching contours. Stretching the entire SVG distorts the duck
  // and can briefly lift the water through the status text on the way down.
  const moving = previous && previous !== level && !matchMedia('(prefers-reduced-motion:reduce)').matches;
  const contours = () => [...water.querySelectorAll('#under path, g[clip-path] path, :scope > .bloom, :scope > path[stroke-dasharray]')];
  const before = moving ? contours().map((path) => getComputedStyle(path).getPropertyValue('d')) : [];
  const duckPosition = () => /** @type {SVGGElement|null} */ (water.querySelector('g#duck'))?.transform.baseVal.getItem(0).matrix;
  const oldDuck = duckPosition();
  water.innerHTML = art;
  if (moving) {
    const timing = { duration: 720, easing: 'ease' };
    contours().forEach((path, i) => {
      const d = before[i];
      if (d && d !== 'none') path.animate([{ d }, { d: getComputedStyle(path).getPropertyValue('d') }], timing);
    });
    water
      .querySelectorAll('.glint')
      .forEach((g) => g.animate([{ opacity: 0, offset: 0 }, { opacity: 0, offset: 0.82 }, { opacity: 1 }], { duration: 720 }));
    const duck = water.querySelector('g#duck');
    const point = duckPosition();
    if (duck && oldDuck && point) {
      const move = `translate(${oldDuck.e - point.e}px,${oldDuck.f - point.f}px)`;
      duck.animate([{ transform: move }, { transform: 'translate(0,0)' }], { ...timing, composite: 'add' });
    }
  }
}
