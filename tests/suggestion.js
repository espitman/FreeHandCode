const {app, ipcMain} = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"fh-suggest-"));
app.setPath("userData",temp);
app.once("browser-window-created", (_, win) => {
  const run = script => win.webContents.executeJavaScript(script);
  win.webContents.once("did-finish-load", async () => {
    try {
      const requests = [];
      ipcMain.removeHandler("suggest-next");
      ipcMain.handle("suggest-next", async (_, data) => {
        requests.push(data);
        return "نتیجه رو هم نشون بده";
      });
      await new Promise(resolve=>setTimeout(resolve,400));
      await run(`
        window.setupSuggestion = () => {
          const chat = {cwd:"", title:"test",session:"test",model:"auto",
            messages:[{role:"user", text:"بررسی کن"}, {role:"assistant",model:"selected",text:"انجام شد"}]};
          chats = [chat]; current=running=chat; box.value="";
          eventReceived({type:"turn_end",session:"test", status:"replied"});
          eventReceived({type:"idle",session:"test"});
        };
        window.press = (key, shiftKey=false)=>box.dispatchEvent(new KeyboardEvent("keydown",{key,shiftKey,cancelable:true}));
        setupSuggestion();
      `);
      for (let i=0;i<60 && await run('$("suggestion-tab").hidden');i++)
        await new Promise(resolve=>setTimeout(resolve,50));
      assert.equal(requests.length,1);
      assert.equal(requests[0].model,"selected");
      assert.deepEqual(await run('[box.value,box.placeholder,box.dir,$("suggestion-tab").hidden,press("Tab",true)]'),
        ["","نتیجه رو هم نشون بده","rtl",false,true]);
      assert.deepEqual(await run('[press("Tab"),box.value,$("suggestion-tab").hidden,current.messages.length]'),
        [false,"نتیجه رو هم نشون بده",true,2]);
      assert.deepEqual(await run(`(async()=>{
        const badge=document.createElement("kbd");
        const input=document.createElement("textarea");
        input.placeholder="original";
        let resolve, canceled=0;
        const s=createSuggestion(input,badge,()=>new Promise(r=>resolve=r),()=>canceled++,()=>true,textDirection);
        const start=async()=>{
          s.stage(current,current.messages.at(-1),Promise.resolve());
          const finished=s.idle(current);await Promise.resolve();
          return {finished};
        };
        let pending=await start();
        input.value="my draft";input.dispatchEvent(new Event("input"));
        resolve("late");await pending.finished;
        const preserved=input.value==="my draft"&&input.placeholder==="original";
        input.value="";
        pending=await start();s.clear();resolve("wrong chat");await pending.finished;
        const ignored=input.placeholder==="original";
        pending=await start();resolve("Test it");await pending.finished;
        input.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));
        return [preserved,ignored,canceled,input.placeholder,badge.hidden];
      })()`),[true,true,2,"original",true]);
      console.log("Suggestion UI passed");
      app.exit(0);
    } catch (error) { console.error(error); app.exit(1); }
  });
});
setTimeout(()=>app.exit(2),20000);
require("../main");
