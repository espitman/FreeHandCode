const { app } = require("electron");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const assert = require("node:assert/strict");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-"));
app.setPath("userData", temp);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.once("browser-window-created", (_, win) => {
  const wc = win.webContents;
  const run = (script) => wc.executeJavaScript(script);
  wc.once("did-finish-load", async () => {
    try {
      await wait(500);
      await run(`
 const demo=n=>{current={cwd:'/tmp/demo',title:'نمونه',messages:Array.from({length:n},(_,i)=>[
 {role:'user',text:'پیام '+i+' برای بررسی نمایش فارسی'},
 {role:'assistant',text:'این یک پاسخ آزمایشی برای بررسی جایگاه کارت در گفت‌وگو است. '.repeat(5)}]).flat()};chats=[current];draw()}
 demo(36)
 const railTest=document.getElementById('timeline')
 railTest.children[17].dispatchEvent(new MouseEvent('mouseenter'))
 `);
      await wait(250);
      assert.deepEqual(
        await run(
          `[13,14,15,16,17].map(n=>railTest.children[n].firstChild.offsetWidth)`,
        ),
        [6, 9, 14, 20, 26],
      );
      fs.writeFileSync(
        path.join(temp, "preview.png"),
        (await wc.capturePage()).resize({ width: 980 }).toPNG(),
      );
      console.log(temp);
      await run("document.querySelector('.preview-bookmark').click()");
      assert.equal(
        await run("railTest.children[17].classList.contains('bookmarked')"),
        true,
      );
      await run("railTest.children[17].click()");
      await wait(1200);
      assert.equal(
        await run("railTest.querySelector('.active').dataset.index"),
        "17",
      );
      await run("hideTurnPreview();demo(150)");
      assert.equal(
        await run(
          "railTest.lastChild.offsetTop < railTest.scrollTop+railTest.clientHeight",
        ),
        true,
      );
      await run("demo(0)");
      assert.equal(await run("railTest.children.length"), 0);
      app.exit(0);
    } catch (e) {
      console.error(e);
      app.exit(1);
    }
  });
});
require("../main.js");
