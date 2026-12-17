const { app, desktopCapturer } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
app.whenReady().then(async () => {
  const target = process.argv.find(arg => arg.startsWith('--output='))?.slice(9);
  if (!target) throw new Error('Use --output=absolute-or-relative.png');
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1920, height: 1080 }, fetchWindowIcons: false });
  const candidates = sources.filter(source => /^Dota 2(?:\s|$)/i.test(source.name));
  if (candidates.length !== 1) throw new Error('Expected exactly one Dota 2 window.');
  const output = path.resolve(target); fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, candidates[0].thumbnail.toPNG());
  console.log(JSON.stringify({ output, ...candidates[0].thumbnail.getSize() }));
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
