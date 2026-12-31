(() => {
  'use strict';

  const scene = document.querySelector('.login-landscape');
  const canvas = scene.querySelector('canvas');
  const toggle = document.getElementById('landscape-toggle');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const photo = new Image();
  const { width, height } = canvas;
  const horizon = 459;
  const skyHeight = 380;
  const random = Math.random;
  const { sin, cos } = Math;

  // All distances use the original 1400 × 933 lake composition, before CSS cropping.
  // Separate the bright sky from the ridge once, keeping distant peaks fixed.
  function splitSky() {
    const ridge = document.createElement('canvas');
    ridge.width = width;
    ridge.height = skyHeight;
    const ctx = ridge.getContext('2d');
    ctx.drawImage(photo, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, skyHeight);
    const sky = document.createElement('canvas');
    sky.width = width;
    sky.height = skyHeight;
    const clouds = sky.getContext('2d');
    const layer = clouds.createImageData(width, skyHeight);
    layer.data.set(pixels.data);
    // Search for the strongest light-to-dark transition close to the skyline.
    // A brightness threshold alone also cuts holes in shaded parts of clouds.
    const peaks = [[0,329],[35,348],[76,348],[90,359],[122,348],[155,350],
      [210,338],[273,354],[348,313],[450,371],[520,354],[565,332],[613,325],
      [672,303],[697,311],[742,297],[765,294],[824,259],[854,259],[895,275],
      [936,261],[1031,293],[1111,270],[1154,296],[1204,283],[1249,294],
      [1280,283],[1320,282],[1400,242]];
    const haze = [203, 222, 237];
    const skyline = [];
    let segment = 1;
    for (let x = 0; x < width; x++) {
      if (x > peaks[segment][0]) segment++;
      const [a, left] = peaks[segment - 1];
      const [b, right] = peaks[segment];
      const estimate = Math.round(left + (right - left) * (x - a) / (b - a));
      let edge = estimate, strongest = 0;
      for (let y = estimate - 14; y <= Math.min(estimate + 14, skyHeight - 2); y++) {
        const i = 4 * (y * width + x);
        const drop = pixels.data[i - 4 * width] - pixels.data[i + 4 * width];
        if (drop > strongest) { strongest = drop; edge = y; }
      }
      skyline.push(edge);
    }
    for (let x = 0; x < width; x++) {
      const neighbours = skyline.slice(Math.max(0, x - 3), x + 4).sort((a, b) => a - b);
      const median = neighbours[Math.floor(neighbours.length / 2)];
      const edge = Math.abs(skyline[x] - median) > 2 ? median : skyline[x];
      for (let y = 0; y < skyHeight; y++) {
        const i = 4 * (y * width + x);
        if (y < edge) pixels.data[i + 3] = 0;
        if (y < edge - 45) continue;
        const amount = Math.min(1, (y - edge + 45) / 43);
        for (let c = 0; c < 3; c++) {
          layer.data[i + c] += (haze[c] - layer.data[i + c]) * amount;
        }
      }
    }
    ctx.putImageData(pixels, 0, 0);
    clouds.putImageData(layer, 0, 0);
    // Crossfade the two ends so clouds can travel continuously in one direction.
    const fade = clouds.createLinearGradient(0, 0, 120, 0);
    fade.addColorStop(0, 'transparent');
    fade.addColorStop(1, 'black');
    clouds.globalCompositeOperation = 'destination-in';
    clouds.fillStyle = fade;
    clouds.fillRect(0, 0, width, skyHeight);
    return { sky, ridge };
  }

  // Keep water effects off shoreline flowers, reeds and rocks.
  const shore = [[0, 584], [100, 568], [150, 651], [220, 632], [330, 650],
    [362, 706], [470, 748], [558, 669], [613, 744], [710, 718], [800, 778],
    [900, 766], [1050, 811], [1160, 823], [1280, 858], [1400, 880]];
  function lakeSurface() {
    const water = new Path2D();
    water.moveTo(0, horizon);
    for (const [x, y] of shore) water.lineTo(x, y);
    water.lineTo(width, horizon);
    water.closePath();
    const glint = document.createElement('canvas');
    glint.width = 32;
    glint.height = 10;
    const brush = glint.getContext('2d');
    brush.scale(3.2, 1);
    const glow = brush.createRadialGradient(5, 5, 0, 5, 5, 5);
    glow.addColorStop(0, '#fffff7');
    glow.addColorStop(0.32, '#fffbeabc');
    glow.addColorStop(1, '#fffbea00');
    brush.fillStyle = glow;
    brush.fillRect(0, 0, 10, 10);
    const lights = Array.from({ length: 1900 }, () => {
      const depth = random();
      const x = random() * width;
      const shine = 0.36 + 0.64 * Math.exp(-(((x - 410) / (140 + depth * 210)) ** 2));
      return { x, y: horizon + 20 + depth * 335, size: 0.45 + depth, shine,
        phase: random() * 6.28, speed: 1.6 + random() * 2.7 };
    });
    return (ctx, t) => {
      ctx.save();
      ctx.clip(water);
      // Ripples have shorter projected wavelengths at the far bank.
      for (let y = horizon; y < 880; y += 2) {
        const d = (y - horizon) / 420;
        const phase = 130 * Math.log(1 + d);
        const offset = (sin(phase - t * 2.3) * 4 + sin(phase * 2.2 + t * 3)) * d;
        const rise = sin(phase * 1.7 - t * 3.1) * 2.6 * d;
        ctx.drawImage(photo, 0, y + rise, width, 2, offset, y, width, 2);
      }
      for (const light of lights) {
        const { x, y, size, shine, phase, speed } = light;
        const wave = t * speed + phase;
        const intensity = Math.max(0, sin(wave) * 0.72 + sin(wave * 1.6 + y) * 0.28);
        if (intensity < 0.26) continue;
        const highlight = Math.min(1, intensity ** 3 * 1.65);
        const px = x + cos(wave) * size * 4;
        const py = y + size * sin(wave);
        ctx.globalAlpha = highlight * shine;
        ctx.drawImage(glint, px, py, (9 + highlight * 17) * size, 6 * size);
      }
      ctx.restore();
    };
  }

  function meadow() {
    const colours = ['#6c7929', '#98932c', '#bcb447', '#586720', '#dcc359', '#f4de89'];
    const blades = Array.from({ length: 590 }, () => {
      const x = random() * 1070;
      const y = Math.min(912, 684 + x * 0.23) + random() * 254;
      return { x, y, length: 34 + random() * 102, lean: random() * 62 - 28,
        colour: colours[Math.floor(random() * colours.length)], seed: random(), bend: 0, speed: 0 };
    }).sort((a, b) => a.y - b.y);
    return (ctx, t, step) => {
      ctx.save();
      ctx.globalAlpha = 0.8;
      for (const blade of blades) {
        const { x, y, length, lean, seed, colour } = blade;
        // A travelling gust drives a damped spring. Roots stay planted and tips lag.
        const gust = 0.42 + 0.48 * sin(t * 1.85 - x * 0.011) + 0.24 * sin(t * 3.2 - x * 0.024 + seed);
        const force = gust * length * 0.21;
        blade.speed += ((force - blade.bend) * (40 + seed * 25) - 9 * blade.speed) * step;
        blade.bend += blade.speed * step;
        const tip = x + lean + blade.bend;
        const top = y - length + blade.bend ** 2 / (2 * length);
        ctx.fillStyle = colour;
        ctx.beginPath();
        ctx.moveTo(x - 1.3, y);
        ctx.quadraticCurveTo(x + lean * 0.24, y - length * 0.6, tip, top);
        ctx.quadraticCurveTo(x + 3 + lean * 0.24, y - length * 0.6, x + 1.3, y);
        ctx.fill();
        if (seed > 0.92) {
          ctx.fillStyle = seed > 0.97 ? '#fff9d9' : '#bb984a';
          ctx.beginPath();
          ctx.ellipse(tip, top, 1.6, 6, (tip - x) / length, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    };
  }

  function renderer() {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;
    const { sky, ridge } = splitSky();
    const water = lakeSurface();
    const grass = meadow();
    return (t, step) => {
      ctx.drawImage(photo, 0, 0);
      const span = width - 120;
      const drift = (t * 4.8) % span;
      for (let x = drift - 2 * span; x < width; x += span) ctx.drawImage(sky, x, 0);
      ctx.drawImage(ridge, 0, 0);
      water(ctx, t);
      grass(ctx, t, step);
    };
  }

  let draw, frame, previous, elapsed = 0, paused = false, visible = false;
  function animate(now) {
    frame = requestAnimationFrame(animate);
    if (now - previous < 1000 / 30 - 1) return;
    const step = previous ? Math.min(0.06, (now - previous) / 1000) : 0;
    previous = now;
    elapsed += step;
    draw(elapsed, step);
    canvas.hidden = false;
  }

  function update() {
    cancelAnimationFrame(frame);
    previous = 0;
    const active = document.body.dataset.surface === 'account' && document.body.dataset.accountView === 'auth';
    toggle.hidden = motion.matches || !active || !draw;
    if (!active || motion.matches) canvas.hidden = true;
    if (!active || motion.matches || paused || document.hidden || !visible) return;
    if (!photo.src) photo.src = 'assets/journal-demo-lake.webp';
    if (draw) frame = requestAnimationFrame(animate);
  }

  photo.onload = () => {
    try { draw = renderer(); } catch { return; } // Static CSS cover remains available.
    update();
  };
  toggle.addEventListener('click', () => {
    paused = !paused;
    toggle.classList.toggle('paused', paused);
    toggle.setAttribute('aria-label', paused ? '播放风景动画' : '暂停风景动画');
    update();
  });
  motion.addEventListener('change', update);
  document.addEventListener('visibilitychange', update);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update(); }).observe(scene);
  new MutationObserver(update).observe(document.body, {
    attributeFilter: ['data-surface', 'data-account-view']
  });
})();
