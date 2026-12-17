const fs = require('node:fs/promises');
const path = require('node:path');
const heroes = require('../data/heroes.json');
const root = path.join(__dirname, '../ui/assets/heroes');
async function run() {
  await fs.mkdir(root, { recursive: true });
  const pending = [...heroes]; let count = 0; const failed = [];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (pending.length) {
      const hero = pending.shift(); const target = path.join(root, `${hero.id}.png`);
      try {
        await fs.access(target); count++; continue;
      } catch {}
      try {
        const response = await fetch(`https://cdn.cloudflare.steamstatic.com${hero.img}`, { signal: AbortSignal.timeout(20000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > 2 * 1024 * 1024 || !bytes.subarray(1,4).equals(Buffer.from('PNG'))) throw new Error('Invalid portrait');
        await fs.writeFile(target, bytes); count++;
      } catch (error) { failed.push({ hero: hero.localized_name, error: error.message }); }
    }
  }));
  console.log(JSON.stringify({ cached: count, failed }));
  if (failed.length) process.exitCode = 1;
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
