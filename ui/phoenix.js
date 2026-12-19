// Keep one particle layer per window. A new draft snapshot replaces the header
// but shouldn't restart the flight of every spark.
const layer = document.createElement('span');
layer.className = 'phoenix-embers';
layer.setAttribute('aria-hidden', 'true');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const between = (min, max) => min + Math.random() * (max - min);

function spark(index, { mini = false, burst = false } = {}) {
  const side = index % 2 ? 1 : -1;
  // Launch from the crown, tail or wings, in units of the icon's width.
  const crown = index % 5 === 2;
  const tail = index % 3 === 0;
  const x = side * (crown ? .02 : tail ? between(.04, .15) : between(.25, .42));
  const y = crown ? -.38 : tail ? between(.24, .4) : between(-.29, .08);
  const reach = side * (crown ? between(.08, .35) : between(.56, mini ? .77 : burst ? 1.08 : .94));
  const rise = (crown ? .82 : between(.42, .81)) + y;
  const drift = between(-.14, .14);
  const size = between(.55, 1.12);
  const duration = burst ? between(690, 1090) : between(2000, 3700);
  const particle = document.createElement('i');
  layer.append(particle);
  const frame = (offset, dx, dy, angle, scale, opacity) => ({
    offset, opacity,
    transform: `translate(${dx}em, ${dy}em) rotate(${angle * side}deg) scale(${scale * size})`
  });
  const flight = particle.animate([
    frame(0, x, y, 60, .3, 0),
    frame(.1, x + (reach - x) * .32, y - rise * .14, crown ? 18 : 52, burst ? 1.35 : 1, 1),
    frame(.31, x + (reach - x) * .8, y - rise * .42, 29, 1, .94),
    frame(.53, reach, y - rise * .68, -9, .7, .58),
    frame(.67, reach + drift, y - rise * .83, 20, .78, .8),
    frame(.86, reach + drift * .5, y - rise, -16, .25, 0),
    frame(1, reach, y - rise, 0, 0, 0)
  ], {
    duration, iterations: burst ? 1 : Infinity,
    delay: burst ? between(0, 135) : -duration * ((index * .618) % 1)
  });
  if (burst) flight.onfinish = () => particle.remove();
}

function refresh() {
  for (const animation of layer.getAnimations({ subtree: true })) animation.cancel();
  layer.replaceChildren();
  if (reducedMotion.matches || !layer.isConnected) return;
  const mini = Boolean(layer.closest('.bar'));
  const count = mini ? 6 : 12;
  for (let i = 0; i < count; i++) spark(i, { mini });
}

let lastBurst = -Infinity;
function flare() {
  const now = performance.now();
  if (reducedMotion.matches || now - lastBurst < 1100) return;
  lastBurst = now;
  for (let i = 0; i < 9; i++) spark(i, { burst: true });
}

reducedMotion.addEventListener('change', refresh);
export function mountEmbers(mark) {
  mark.append(layer);
  if (!layer.childElementCount) refresh();
  const home = mark.closest('.brand');
  if (home) {
    home.addEventListener('pointerenter', flare);
    home.addEventListener('focus', () => { if (home.matches(':focus-visible')) flare(); });
  }
}
