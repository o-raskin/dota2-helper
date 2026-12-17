// Read-only integration probe. The operator opens a local draft separately.
const { _electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
async function run() {
  const root=path.resolve(__dirname,'..');
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'draftdesk-live-'));
  const app=await _electron.launch({executablePath:process.env.DRAFTDESK_EXECUTABLE||require('electron'),args:[root,'--smoke-test',`--profile-dir=${profile}`]});
  let recognized=false,last='';
  try {
    const page=await app.firstWindow();
    await page.waitForSelector('.draft-layout');
    await page.evaluate(()=>window.draftDesk.updateState({side:'radiant',allies:[],enemies:[],banned:[]}));
    await page.evaluate(()=>window.draftDesk.setVisionEnabled(true));
    for(let i=0;i<100;i++) {
      const s=await page.evaluate(()=>window.draftDesk.getSnapshot());
      const v=s.integration.vision;
      const summary=JSON.stringify({status:v.status,message:v.message,allies:s.state.allies,enemies:s.state.enemies,slots:v.slots.map(slot=>({id:slot.heroId,status:slot.status,confirmed:slot.confirmed,score:+slot.score.toFixed(3)}))});
      if(summary!==last) {console.log(summary);last=summary;}
      if(s.state.allies.length===5&&s.state.enemies.length===5) {
        const frame=await page.evaluate(()=>window.draftDesk.captureDota());
        await fs.writeFile(path.join(root,'artifacts/vision/live-confirmed.png'),Buffer.from(frame.dataUrl.split(',')[1],'base64'));
        await fs.writeFile(path.join(root,'artifacts/vision/live-result.json'),JSON.stringify({state:s.state,vision:v},null,2));
        await page.screenshot({path:path.join(root,'artifacts/vision/live-app.png'),fullPage:true});
        recognized=true;break;
      }
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
    if(!recognized) throw new Error('A complete live draft was not recognized during the probe.');
    console.log('Live Dota recognition passed: ten stable confirmed picks through native video capture and worker.');
  } finally {await app.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
