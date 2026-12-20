// Test helper: saves pictures of the window, then quits. Only runs when AMM_SHOT is set.
const fs = require('fs');
const path = require('path');
module.exports = function shot(win, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const { app } = require('electron');
  const steps = JSON.parse(process.env.AMM_SHOT_STEPS || '[["main",""]]');
  win.webContents.once('did-finish-load', async () => {
    win.show();
    const errs = [];
    win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') errs.push(e.level + ': ' + e.message); });
    for (const [name, js] of steps) {
      await new Promise((r) => setTimeout(r, 1200));
      if (js) await win.webContents.executeJavaScript(js).catch((e) => errs.push('step ' + name + ': ' + e.message));
      await new Promise((r) => setTimeout(r, 900));
      const h = await win.webContents.executeJavaScript('document.documentElement.scrollHeight');
      const want = [1280, process.env.AMM_SHOT_H ? Number(process.env.AMM_SHOT_H) : Math.min(Math.max(h, 600), 4000)];
      const cur = win.getContentSize();
      if (cur[0] !== want[0] || cur[1] !== want[1]) win.setContentSize(want[0], want[1]); // a resize closes open menus
      await new Promise((r) => setTimeout(r, 500));
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 }); // no hover in the picture
      await new Promise((r) => setTimeout(r, 150));
      console.log('shot: capturing', name);
      const img = await win.webContents.capturePage();
      console.log('shot: captured', name);
      fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG());
    }
    fs.writeFileSync(path.join(dir, 'errors.txt'), errs.join('\n'));
    app.exit(0);
  });
};
