const { app, BrowserWindow, dialog } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "freehand-test-"));
app.setPath("userData", temp);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [temp] });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn) {
  for (let n = 0; n < 300; n++) {
    if (await fn()) return;
    await sleep(100);
  }
  throw Error("Timed out: " + fn);
}
app.once("browser-window-created", (_, win) => {
  const wc = win.webContents;
  const run = (script) => wc.executeJavaScript(script);
  wc.on("console-message", (d) => {
    if (d.level === "error") console.error(d.message);
  });
  wc.once("did-finish-load", async () => {
    try {
      await sleep(400);
      assert.equal(await run("typeof require"), "undefined");
      console.log(await run("document.body.innerText.slice(0,400)"));
      console.log(temp);
      assert.equal(
        await run("document.getElementById('app-version').textContent"),
        "v" + require("../package.json").version,
      );
      assert.equal(
        await run("document.body.classList.contains('booting')"),
        false,
      );
      assert.equal(
        await run("getComputedStyle(document.getElementById('boot-skeleton')).display"),
        "none",
      );
      assert.deepEqual(
        await run(`(() => {
          document.body.classList.add("booting");
          const main = getComputedStyle(document.getElementById("boot-skeleton"));
          const side = getComputedStyle(document.getElementById("boot-projects"));
          const result = [main.display, side.display, document.querySelectorAll("#boot-skeleton .boot-row").length];
          document.body.classList.remove("booting");
          return result;
        })()`),
        ["flex", "flex", 3],
      );
      fs.writeFileSync(path.join(temp, "report.txt"), "quarterly report\n");
      const picked = await run("window.api.pickAttachments()");
      assert.deepEqual(
        picked.map((a) => [a.kind, a.name, a.path === temp || a.path.endsWith("report.txt")]),
        [["folder", path.basename(temp), true]],
      );
      const info = await run(
        "window.api.attachmentInfo([" +
          JSON.stringify(path.join(temp, "report.txt")) +
          "])",
      );
      assert.deepEqual(
        info.map((a) => [a.kind, a.name, a.path, a.size]),
        [["file", "report.txt", path.join(temp, "report.txt"), 17]],
      );
      const chips = await run(`(() => {
        addAttachmentList([
          { kind: "file", name: "report.txt", path: "/tmp/report.txt", size: 2048 },
          { kind: "folder", name: "src", path: "/tmp/src", size: 0 },
        ]);
        const names = Array.from(
          document.querySelectorAll("#attachments .attachment-file .attachment-name"),
          (el) => el.textContent,
        );
        const payload = {
          images: serializeAttachments(attachments),
          files: serializeFiles(attachments),
          persisted: cleanQueueImages(attachments),
          hidden: document.getElementById("attachments").hidden,
        };
        document.querySelector("#attachments .attachment button").click();
        const afterRemove = attachments.length;
        attachments = [];
        renderAttachments();
        return { names, payload, afterRemove };
      })()`);
      assert.deepEqual(chips.names, ["report.txt", "src"]);
      assert.deepEqual(chips.payload.images, []);
      assert.deepEqual(chips.payload.files, [
        { name: "report.txt", path: "/tmp/report.txt", kind: "file" },
        { name: "src", path: "/tmp/src", kind: "folder" },
      ]);
      assert.deepEqual(chips.payload.persisted, [
        { kind: "file", name: "report.txt", path: "/tmp/report.txt", size: 2048 },
        { kind: "folder", name: "src", path: "/tmp/src", size: 0 },
      ]);
      assert.equal(chips.payload.hidden, false);
      assert.equal(chips.afterRemove, 1);
      fs.writeFileSync(
        path.join(temp, "welcome.png"),
        (await wc.capturePage()).resize({ width: 850 }).toPNG(),
      );
      await run("document.getElementById('open').click()");
      await until(() => run("!!document.querySelector('.thread')"));
      await until(() =>
        run(
          "Array.from(document.querySelectorAll('option')).some(o=>o.value==='glm-5.3-flash')",
        ),
      );
      assert.deepEqual(
        await run(`(() => {
        const picker=document.getElementById("model")
        picker.focus()
        const style=getComputedStyle(picker)
        return [style.textAlignLast,style.outlineStyle,
          picker.querySelector('option[value="glm-5.3-flash"]').parentElement.label,
          picker.querySelector('option[value="deepseek-v4-pro"]').parentElement.label]
      })()`),
        ["right", "none", "GLM", "DeepSeek"],
      );
      assert.deepEqual(
        await run(
          "Array.from(document.querySelector('#effort').options,o=>o.value)",
        ),
        ["auto","low", "high", "max"],
      );
      await run(
        "const level=document.querySelector('#effort');level.value='low';level.dispatchEvent(new Event('change'))",
      );
      if(process.env.TEST_JEV){
        await run("picker.value='auto';picker.dispatchEvent(new Event('change'))")
        assert.equal(await run("effortPicker.value"),"auto")
      }
      for (const msg of [
        "بدون استفاده از ابزار فقط بنویس FH42",
        "Repeat your last answer only, no tools",
      ]) {
        if (msg.startsWith("Repeat"))
          await run(
            "const p=document.querySelector('#model');p.value='glm-5.3-flash';p.dispatchEvent(new Event('change'))",
          );
        await run(
          "document.querySelector('textarea').value=" +
            JSON.stringify(msg) +
            ";document.getElementById('send').click()",
        );
        if (!msg.startsWith("Repeat")) {
          await until(() => run("!!current?.messages.some(m=>m.role==='user')"));
          assert.equal(await run("current.title"), msg);
          assert.equal(
            await run("document.getElementById('title').textContent"),
            msg,
          );
          assert.equal(
            await run(
              "[...document.querySelectorAll('.thread')].some(r=>r.textContent.includes(current.title))",
            ),
            true,
          );
        }
        await until(() =>
          run("document.getElementById('send').title==='Send'"),
        );
        const answer = await run(
          "document.querySelector('.assistant:last-child .body').textContent",
        );
        if(process.env.TEST_JEV&&!msg.startsWith("Repeat")){
          const route=await run("current.messages.at(-1).steps.find(s=>s.kind==='route')?.label")
          console.log(route)
          assert.match(route,/Jev/)
        }
        console.log(answer.slice(0, 120));
        assert.equal(answer.trim(), "FH42");
        await until(() => run("!!document.querySelector('.assistant:last-child .meta .task-usage')"));
        const meter = await run("document.querySelector('.assistant:last-child .task-usage').textContent");
        console.log(meter);
        assert.match(meter, /Weekly (?:0%|[≈<][0-9.]+%|—)/);
        assert.match(meter, /5h usage (?:0%|[≈<][0-9.]+%|—)/);
        const shownModel = await run("document.querySelector('.assistant:last-child .meta .task-model')?.textContent");
        assert.ok(shownModel, "assistant model badge is shown");
        const badgeInfo = await run(`(() => {
          const badge = document.querySelector('.assistant:last-child .meta .task-model');
          const reply = current.messages.at(-1);
          return { text: badge?.textContent || "", model: reply.model || "", effort: reply.effort || "" };
        })()`);
        if (badgeInfo.model) {
          const label = { auto: "Auto", none: "Off", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max", on: "On", off: "Off" }[badgeInfo.effort] || badgeInfo.effort;
          assert.equal(badgeInfo.text, [badgeInfo.model, label].filter(Boolean).join(" · "));
        }
        assert.deepEqual(
          await run(`(() => {
            const meta = document.querySelector(".assistant:last-child .meta");
            return [!!meta?.querySelector("button.copy"),
              /^\\d{2}:\\d{2}$/.test(meta?.querySelector("time")?.textContent || "")];
          })()`),
          [true, true],
        );
      }
      fs.writeFileSync(
        path.join(temp, "chat.png"),
        (await wc.capturePage()).resize({ width: 990 }).toPNG(),
      );
      wc.reload();
      await until(() =>
        run(
          "document.querySelectorAll('.assistant').length===2 && !document.querySelector('#model').disabled",
        ),
      );
      assert.equal(await run(`(() => {
        const t=document.querySelector('.assistant:last-child .steps-total')
        return !!t && /^(\\d+(\\.\\d)?s|\\d+m \\d+s)$/.test(t.textContent) &&
          t.parentElement.classList.contains('steps-bar') &&
          t.parentElement.lastElementChild===t
      })()`),true)
      assert.equal(
        await run("document.querySelector('#model').value"),
        "glm-5.3-flash",
      );
      assert.equal(
        await run("document.querySelector('#effort').value"),
        "high",
      );
      assert.deepEqual(await run(`(() => {
        const reply=current.messages.at(-1)
        const start=reply.steps.length
        for(const e of [
          {type:'model_call'}, {type:'retry',status:429,wait_s:8,attempt:1},
          {type:'retry_end'}, {type:'reasoning'}, {type:'reasoning'},
          {type:'text',delta:''},{type:'compaction_start'},
          {type:'compaction_failed',note:'Kept history'}
        ])eventReceived({...e,session:current.session})
        return reply.steps.slice(start).map(s=>s.kind+':'+s.status)
      })()`),['waiting:done','retry:done','waiting:done','thinking:done','writing:done','compaction:error'])
      assert.deepEqual(await run(`(() => {
        const chat={messages:[{steps:[{kind:'waiting',label:'Waiting',status:'running',at:1234}]}]}
        recoverRunningSteps(chat)
        return chat.messages[0].steps.map(s=>s.status+':'+s.endedAt)
      })()`),['stopped:1234'])
      assert.deepEqual(await run(`(() => {
        const reply=current.messages.at(-1), total=reply.steps.length
        const sel='.assistant:last-child .step-item'
        const more=document.querySelector('.assistant:last-child .steps-more')
        const hidden=total-3
        const label='Show '+hidden+' earlier step'+(hidden===1?'':'s')
        const before=document.querySelectorAll(sel).length===3 && more?.textContent===label
        more?.click()
        return [before,document.querySelectorAll(sel).length===total,
          document.querySelector('.assistant:last-child .steps-more')?.textContent==='Hide earlier steps']
      })()`),[true,true,true])
      assert.deepEqual(await run(`(() => {
        const row=document.querySelector('.message.user')
        const meta=row.querySelector('.meta')
        const cs=getComputedStyle(meta)
        return [cs.opacity,cs.visibility,!!meta.querySelector('time'),
          !!meta.querySelector('.copy'),!!meta.querySelector('.edit')]
      })()`),["0","hidden",true,true,true])
      assert.deepEqual(await run(`(() => {
        document.querySelector('.message.user .meta .edit').click()
        const editor=document.querySelector('.message.user .edit-box')
        return [!!editor,editor?.querySelector('textarea')?.value]
      })()`),[true,"بدون استفاده از ابزار فقط بنویس FH42"])
      await run("document.querySelector('.message.user .edit-actions button').click()")
      assert.equal(await run("!!document.querySelector('.edit-box')"),false)
      await run(`(() => {
        document.querySelector('.message.user .meta .edit').click()
        const t=document.querySelector('.edit-input')
        t.value='بدون استفاده از ابزار فقط بنویس FH43'
        document.querySelector('.edit-actions .save').click()
      })()`)
      await until(() => run("document.querySelector('.assistant:last-child .body')?.textContent.trim()==='FH43' && document.getElementById('send').title==='Send'"))
      assert.deepEqual(await run(`[document.querySelectorAll('.message.user').length,
        document.querySelector('.message.user .user-bubble').textContent.trim(),
        current.messages.length]`),[1,"بدون استفاده از ابزار فقط بنویس FH43",2])
      assert.deepEqual(await run(`(() => {
        const before=current.messages.length;
        current.messages.push(
          {role:'user',text:'sent while busy',queued:true},
          {role:'assistant',text:'answer'},
          {role:'user',text:'target message'}
        );
        messages(true);
        const rows=[...document.querySelectorAll('#messages .message.user')];
        const queued=rows.at(-2),normal=rows.at(-1);
        const ctx=rewindContext(current,current.messages.length-1);
        const result=[
          !!queued.querySelector('.meta .edit'),
          !!queued.querySelector('.meta .rewind'),
          !!normal.querySelector('.meta .edit'),
          !!normal.querySelector('.meta .rewind'),
          ctx.target,
          ctx.userMessages.length,
          ctx.userMessages.some(m=>m.text==='sent while busy')
        ];
        current.messages.length=before;messages(true);
        return result;
      })()`),[false,false,true,true,1,2,false]);
      assert.deepEqual(await run(`(() => {
        const before=current.messages.length;
        const oldWaiting=waiting.get(current);
        const oldQueue=current.queue?JSON.parse(JSON.stringify(current.queue)):null;
        const sid='smoke-steer-1';
        syncWaiting(current,{queued_messages:[
          {id:sid,text:'steer now',mode:'steer'},
          {id:'smoke-queue-1',text:'later',mode:'queue'}
        ]});
        const row=current.messages.at(-1);
        const queueNow=(waiting.get(current)||[]).map(x=>x.mode+':'+x.text);
        const pending=!!row.steerPending;
        eventReceived({type:'user',session:current.session,text:'steer now',queued:true,queue_id:sid});
        const matches=current.messages.filter(m=>m.role==='user'&&m.text==='steer now').length;
        const delivered=row.queued===true&&!row.steerPending;
        current.messages.length=before;
        if(oldWaiting===undefined) waiting.delete(current); else waiting.set(current,oldWaiting);
        if(oldQueue) current.queue=oldQueue; else delete current.queue;
        persistQueue(current);messages(true);
        return [queueNow.join('|'),row.role,pending,row.queued,matches,delivered];
      })()`),['queue:later','user',true,true,1,true]);
      assert.deepEqual(await run(`(() => {
        renderAccount({email:'saeed.heidari@example.com'})
        return [document.getElementById('account-avatar').textContent,
          document.getElementById('account-name').textContent,
          document.getElementById('account-name').title]
      })()`),['SH','saeed.heidari','OpenCode · saeed.heidari@example.com'])
      assert.deepEqual(await run(`(() => {
        const before=chats.length, cwd=current.cwd;
        document.querySelector('.project-new')?.click();
        return [chats.length===before+1,
          chats.filter(c=>c.cwd===cwd).length===2,
          current.cwd===cwd && !current.session,
          document.querySelectorAll('.project-group .thread').length===2,
          document.querySelector('.project-new')?.title.startsWith('New chat in ')]
      })()`),[true,true,true,true,true])
      assert.deepEqual(await run(`(() => {
        const path=current.cwd;
        const def=projectSections.find(s=>s.id==='projects');
        const initial=def.projects.includes(path);
        document.querySelector('.section-add').click();
        const dlg=document.getElementById('section-dialog');
        const opened=dlg.open && document.getElementById('section-dialog-title').textContent==='New section';
        document.getElementById('section-name').value='Work';
        document.getElementById('section-form').requestSubmit();
        const work=projectSections.find(s=>s.name==='Work');
        const emptySection=!!work && work.projects.length===0 && document.querySelectorAll('.project-section').length===2;
        const menu=document.getElementById('chat-menu');
        const projectHead=()=>document.querySelector('.project-group[data-project="'+CSS.escape(path)+'"] .project-head');
        projectHead().dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:40,clientY:40}));
        const labels=[...menu.querySelectorAll('button')].map(b=>b.textContent.trim());
        const menuOk=!menu.hidden && labels.includes('Projects')&&labels.includes('Work')&&labels.includes('New section…')&&labels.includes('New chat');
        [...menu.querySelectorAll('button')].find(b=>b.textContent.trim()==='Work').click();
        const moved=work.projects.includes(path)&&!def.projects.includes(path)&&!!projectHead();
        projectHead().dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:40,clientY:40}));
        [...menu.querySelectorAll('button')].find(b=>b.textContent.trim()==='New section…').click();
        const newFromProjectDialog=dlg.open && document.getElementById('section-dialog-title').textContent==='New section';
        document.getElementById('section-name').value='Temp';
        document.getElementById('section-form').requestSubmit();
        const temp=projectSections.find(s=>s.name==='Temp');
        const movedNew=!!temp && temp.projects.includes(path) && !work.projects.includes(path);
        const sectionHead=document.querySelector('.project-section[data-section="'+temp.id+'"] .section-head');
        sectionHead.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:40,clientY:40}));
        const sectionMenu=[...menu.querySelectorAll('button')].map(b=>b.textContent.trim());
        [...menu.querySelectorAll('button')].find(b=>b.textContent.trim()==='Rename section').click();
        document.getElementById('section-name').value='Personal';
        document.getElementById('section-form').requestSubmit();
        const renamed=temp.name==='Personal'&&document.querySelector('.project-section[data-section="'+temp.id+'"] .section-toggle span')?.textContent==='Personal';
        document.querySelector('.project-section[data-section="'+temp.id+'"] .section-toggle').click();
        const collapsed=temp.collapsed && document.querySelector('.project-section[data-section="'+temp.id+'"]').classList.contains('collapsed') && !document.querySelector('.project-section[data-section="'+temp.id+'"] .project-group');
        document.querySelector('.project-section[data-section="'+temp.id+'"] .section-toggle').click();
        moveProjectToSection(path,def.id);
        draggedProject=path;
        const target=document.querySelector('.project-section[data-section="'+temp.id+'"]');
        target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true}));
        const dropMarked=target.classList.contains('drop-into');
        target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true}));
        const dragMoved=temp.projects.includes(path)&&!def.projects.includes(path)&&draggedProject===null;
        moveProjectToSection(path,def.id);
        const extra={id:'tmp-project',cwd:'/tmp/fh-other-project',title:'Other',messages:[]};
        chats.push(extra);sidebar();
        const extraGroup=[...document.querySelectorAll('.project-group')].find(g=>g.dataset.project===extra.cwd);
        const extraHead=extraGroup.querySelector('.project-head');
        draggedProject=path;
        const rect=extraHead.getBoundingClientRect();
        extraHead.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,clientY:rect.bottom-1}));
        const reorderMark=extraGroup.classList.contains('drop-after');
        extraHead.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,clientY:rect.bottom-1}));
        const order=projectSections.find(s=>s.id==='projects').projects;
        const reordered=reorderMark&&order.indexOf(path)>order.indexOf(extra.cwd);
        chats.splice(chats.indexOf(extra),1);sidebar();
        document.querySelector('.project-section[data-section="'+temp.id+'"] .section-head').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:40,clientY:40}));
        [...menu.querySelectorAll('button')].find(b=>b.textContent.trim()==='Delete section').click();
        const deleted=!projectSections.some(s=>s.id===temp.id)&&def.projects.includes(path);
        deleteProjectSection(work.id);
        const cleaned=!projectSections.some(s=>s.id===work.id)&&document.querySelectorAll('.project-section').length===1;
        return [initial,opened,emptySection,menuOk,moved,newFromProjectDialog,movedNew,sectionMenu.join(',')==='New section…,Rename section,Delete section',renamed,collapsed,dropMarked,dragMoved,reordered,deleted,cleaned];
      })()`),[true,true,true,true,true,true,true,true,true,true,true,true,true,true,true])
      assert.deepEqual(await run(`(async () => {
        const target=chats.find(c=>c.session);
        target.awaitingTitle=true;
        const initialTitle=target.title;
        eventReceived({type:"title",session:"missing-session",title:"Wrong chat"});
        if(target.title!==initialTitle) throw Error("Title routed to wrong session");
        eventReceived({type:"title",session:target.session,title:"آزمایش عنوان گفتگو"});
        if(target.title!=="آزمایش عنوان گفتگو" || target.awaitingTitle) throw Error("Missing session title");
        target.awaitingTitle=true;
        const threadFor=()=>[...document.querySelectorAll('.project-group .thread')]
          .find(r=>r.textContent.includes(target.title));
        const menu=()=>document.getElementById('chat-menu');
        const openMenuFor=()=>threadFor()?.dispatchEvent(new MouseEvent('contextmenu',{
          bubbles:true,cancelable:true,clientX:50,clientY:50}));
        const pick=label=>[...menu().querySelectorAll('button')]
          .find(b=>b.textContent.trim()===label)?.click();
        openMenuFor();
        const menuOpen=!menu().hidden &&
          [...menu().querySelectorAll('button')].map(b=>b.textContent.trim()).join(',')==='Rename,Copy chat link,Archive,Delete';
        pick('Rename');
        const renameInput=document.querySelector('.thread-rename');
        const renameOpen=!!renameInput && renameInput.value===target.title &&
          document.activeElement===renameInput;
        renameInput.value='Should not save';
        renameInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        const escCancel=target.title!=='Should not save' &&
          !document.querySelector('.thread-rename');
        openMenuFor();
        pick('Rename');
        const input2=document.querySelector('.thread-rename');
        input2.value='Renamed chat';
        input2.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
        eventReceived({type:"title",session:target.session,title:"Late title"});
        const renamed=target.title==='Renamed chat' &&
          !document.querySelector('.thread-rename') &&
          threadFor()?.textContent.includes('Renamed chat');
        let copied='';
        Object.defineProperty(navigator,'clipboard',{configurable:true,
          value:{writeText:async t=>{copied=t}}});
        openMenuFor();
        pick('Copy chat link');
        openMenuFor();
        const linkLabel=[...menu().querySelectorAll('button')]
          .some(b=>b.textContent.trim()==='Copy chat link');
        pick('Archive');
        const archived=[target.archived===true,
          document.querySelectorAll('.project-group .thread').length===1,
          menu().hidden];
        document.getElementById('archived').click();
        const archivedView=[document.getElementById('archived').classList.contains('active'),
          document.querySelectorAll('.project-group .thread').length===1,
          (openMenuFor(),[...menu().querySelectorAll('button')].map(b=>b.textContent.trim()).join(',')==='Rename,Copy chat link,Unarchive,Delete'),
          (pick('Unarchive'),true)];
        const restored=[!target.archived,
          document.querySelectorAll('.project-group .thread').length===0];
        document.getElementById('archived').click();
        openMenuFor();
        pick('Archive');
        document.getElementById('archived').click();
        openMenuFor();
        pick('Delete');
        await new Promise(r=>setTimeout(r,40));
        const linkOk=!!target.id && linkLabel &&
          copied==='freehand://chat/'+encodeURIComponent(target.id) &&
          document.getElementById('status').textContent==='Chat link copied';
        const dialogOpen=document.getElementById('delete-dialog').open;
        document.getElementById('delete-confirm').click();
        return [menuOpen,renameOpen,escCancel,renamed,linkOk,...archived,...archivedView,...restored,dialogOpen,
          chats.length===1,!chats.includes(target),
          !document.getElementById('delete-dialog').open,
          document.getElementById('status').textContent==='Chat deleted']
      })()`),[true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true]);
      assert.deepEqual(await run(`(async () => {
        const w=document.getElementById('waiting');
        const q={cwd:current.cwd,model:current.model,title:'Queued',messages:[],
          queue:[{text:'one',mode:'queue'},{text:'two',mode:'steer'}]};
        hydrateQueue(q);
        chats.push(q); current=q; renderWaiting();
        const hydrated=waiting.get(q).length===2 &&
          !w.hidden && w.querySelectorAll('.waiting-row').length===1 &&
          w.querySelector('.waiting-text').textContent==='one' &&
          w.querySelector('.waiting-count').textContent==='2' &&
          !!w.querySelector('.waiting-toggle') && !w.querySelector('.waiting-more');
        w.querySelector('.waiting-toggle').click();
        const expanded=!!w.querySelector('.waiting-more') &&
          w.querySelectorAll('.waiting-row').length===2 &&
          w.querySelector('.waiting-more .waiting-text').textContent==='two' &&
          w.querySelector('.waiting-toggle').getAttribute('aria-expanded')==='true';
        w.querySelector('.waiting-toggle').click();
        const collapsed=!w.querySelector('.waiting-more') &&
          w.querySelectorAll('.waiting-row').length===1;
        waiting.set(q,[{id:'abc',text:'changed',mode:'queue'}]);
        persistQueue(q);
        await save();
        const saved=(await api.load()).find(c=>c.title==='Queued');
        renderWaiting();
        return [hydrated,expanded,collapsed,
          q.queue.length===1 && q.queue[0].text==='changed' && q.queue[0].mode==='queue',
          saved?.queue?.length===1 && saved.queue[0].text==='changed',
          w.querySelectorAll('.waiting-row').length===1 &&
            w.querySelector('.waiting-text').textContent==='changed' &&
            !w.querySelector('.waiting-toggle')];
      })()`),[true,true,true,true,true,true])
      assert.deepEqual(await run(`(async () => {
        const pause=ms=>new Promise(r=>setTimeout(r,ms));
        const w=document.getElementById('waiting');
        const q={cwd:current.cwd,model:current.model,title:'Queue edit',messages:[]};
        chats.push(q); current=q;
        waiting.set(q,[
          {id:'a',text:'one',mode:'queue'},
          {id:'b',text:'two',mode:'queue'},
          {id:'c',text:'three',mode:'queue'}]);
        persistQueue(q);
        renderWaiting();
        const collapsed=w.querySelectorAll('.waiting-row').length===1 &&
          w.querySelector('.waiting-count').textContent==='3' &&
          !!w.querySelector('.waiting-toggle') && !w.querySelector('.waiting-more');
        w.querySelector('.waiting-toggle').click();
        const rows=[...w.querySelectorAll('.waiting-row')];
        const controls=rows.length===3 && rows.every(r=>
          r.draggable && r.querySelector('.waiting-drag') &&
          r.querySelector('.waiting-edit-btn') && r.querySelector('.waiting-text')) &&
          w.querySelectorAll('.waiting-more .waiting-row').length===2;
        rows[0].querySelector('.waiting-edit-btn').click();
        await pause(50);
        const input=w.querySelector('.waiting-edit-input');
        const opened=!!input && input.value==='one' &&
          w.querySelectorAll('.waiting-edit-actions button').length===2;
        input.value='discard me';
        w.querySelector('.waiting-edit-actions button').click();
        const cancelled=!w.querySelector('.waiting-edit-input') &&
          w.querySelector('.waiting-text').textContent==='one' &&
          pendingFor(q)[0].text==='one';
        w.querySelector('.waiting-edit-btn').click();
        await pause(30);
        w.querySelector('.waiting-edit-input').value='one edited';
        w.querySelector('.waiting-edit-actions button.save').click();
        await pause(120);
        const saved=!w.querySelector('.waiting-edit-input') &&
          pendingFor(q)[0].text==='one edited' &&
          w.querySelector('.waiting-text').textContent==='one edited' &&
          q.queue[0].text==='one edited';
        const resetAfterEdit=!w.querySelector('.waiting-more') &&
          w.querySelectorAll('.waiting-row').length===1;
        w.querySelector('.waiting-toggle').click();
        const diag=[resetAfterEdit, pendingFor(q)[0].text, w.querySelector('.waiting-text')?.textContent, q.queue?.[0]?.text];
        const p=reorderWaiting(['c','a','b']);
        const optimistic=pendingFor(q).map(x=>x.id).join(',');
        await p;
        await pause(60);
        const final=pendingFor(q).map(x=>x.id).join(',');
        return [collapsed,controls,opened,cancelled,...diag,optimistic,final,
          w.querySelectorAll('.waiting-row').length===1 &&
          !w.querySelector('.waiting-more') &&
          w.querySelector('.waiting-count').textContent==='3' &&
          w.querySelector('.waiting-text').textContent==='three'];
      })()`),[true,true,true,true,true,'one edited','one edited','one edited','c,a,b','c,a,b',true])
      assert.deepEqual(await run(`(() => {
        const prevCurrent=current, prevRunning=running, prevModel=statusModel, prevEffort=statusEffort;
        const c={cwd:current.cwd,model:current.model,title:'Model badge',messages:[]};
        chats.push(c); current=c; running=c;
        const el=document.getElementById('status-model');
        statusModel=''; statusEffort=''; draw();
        const empty=el.hidden && el.textContent==='';
        statusModel='deepseek-v4.1-flash'; statusEffort='high'; renderStatusModel();
        const shown=!el.hidden && el.textContent==='deepseek-v4.1-flash · High';
        current=prevCurrent; running=prevRunning; statusModel=prevModel; statusEffort=prevEffort; draw();
        return [empty,shown];
      })()`),[true,true])
      assert.deepEqual(await run(`(() => {
        const prev=current, prevChats=chats.slice();
        const proj=current.cwd.split('/').pop();
        const made=[];
        for (let i=0;i<7;i++) {
          const c={id:'bm'+i,cwd:current.cwd,model:current.model,title:'BM '+i,messages:[
            {role:'user',text:'ask '+i,at:1000+i},
            {role:'assistant',text:'reply '+i,at:1000+i,bookmarked:true,bookmarkedAt:1000+i}]};
          chats.push(c); made.push(c);
        }
        made[0].archived=true;
        draw();
        const rows=[...document.querySelectorAll('#bookmark-list .bookmark-row')];
        const titles=rows.map(r=>r.querySelector('.source-title').textContent);
        const details=rows.every((r,i)=>r.querySelector('.source-detail').textContent==='BM '+(6-i));
        rows[0].click();
        const opened=current===made[6];
        const flash=!!document.querySelector('#messages .message[data-msg="1"].bookmark-flash');
        const userBtn=!!document.querySelector('.message.user .meta button.bookmark');
        const assistantBtn=!!document.querySelector('.message.assistant .meta button.bookmark');
        document.querySelector('.message.assistant .meta button.bookmark').click();
        const removed=!made[6].messages[1].bookmarked && !('bookmarkedAt' in made[6].messages[1]);
        const removedStatus=document.getElementById('status').textContent==='Bookmark removed';
        const afterRemove=[...document.querySelectorAll('#bookmark-list .bookmark-row .source-title')].map(x=>x.textContent);
        document.querySelector('.message.assistant .meta button.bookmark').click();
        const restored=made[6].messages[1].bookmarked && made[6].messages[1].bookmarkedAt>0;
        const afterRestore=[...document.querySelectorAll('#bookmark-list .bookmark-row .source-title')].map(x=>x.textContent);
        chats.splice(0,chats.length,...prevChats); current=prev; draw();
        return [rows.length===5, titles[0]==='reply 6' && titles[4]==='reply 2',
          !titles.includes('reply 0') && !titles.includes('reply 1'), details, opened, flash,
          userBtn, assistantBtn, removed, removedStatus, afterRemove[0]==='reply 5',
          restored, afterRestore[0]==='reply 6'];
      })()`),[true,true,true,true,true,true,true,true,true,true,true,true,true])
      assert.deepEqual(await run(`(async () => {
        const prev=current;
        const icon=${JSON.stringify(path.join(__dirname, "..", "assets", "icon.png"))};
        const c={cwd:current.cwd,model:current.model,title:'Image',messages:[
          {role:'assistant',text:'before ![icon]('+icon+') after'}]};
        chats.push(c); current=c; draw();
        const img=document.querySelector('.assistant:last-child .body img.markdown-image');
        for (let i=0;i<50 && img && !img.src;i++) await new Promise(r=>setTimeout(r,100));
        const ok=!!img && img.src.startsWith('data:image/png;base64,') && img.alt==='icon' && !img.classList.contains('missing');
        const style=getComputedStyle(img||document.body);
        const natural=!!img && style.filter==='none' && style.opacity==='1';
        const text=document.querySelector('.assistant:last-child .body').textContent;
        current=prev; draw();
        return [ok, text==='before  after', natural];
      })()`),[true,true,true])
      assert.deepEqual(await run(`(() => {
        const a={kind:'image',name:'box.png',type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l8V2AAAAAElFTkSuQmCC'};
        const messages=document.createElement('div'); messages.className='message-images';
        const composer=document.createElement('div'); composer.className='attachment';
        const waiting=document.createElement('span'); waiting.className='waiting-images';
        messages.append(attachmentNode(a)); composer.append(attachmentNode(a)); waiting.append(attachmentNode(a));
        document.body.append(messages,composer,waiting);
        const ms=getComputedStyle(messages.querySelector('img'));
        const cs=getComputedStyle(composer.querySelector('img'));
        const ws=getComputedStyle(waiting.querySelector('img'));
        const fixed=ms.width==='180px' && ms.height==='180px' && ms.objectFit==='contain' &&
          cs.width==='56px' && cs.height==='56px' && cs.objectFit==='contain' &&
          ws.width==='22px' && ws.height==='22px' && ws.objectFit==='contain' &&
          !messages.querySelector('img').style.width && !composer.querySelector('img').style.width &&
          !waiting.querySelector('img').style.width;
        messages.remove(); composer.remove(); waiting.remove();
        return [fixed];
      })()`),[true])
      assert.deepEqual(await run(`(() => {
        const c={cwd:current.cwd,model:current.model,title:'Timeline',messages:[
          {role:'user',text:'first'},{role:'assistant',text:'answer one'},
          {role:'user',text:'second'},{role:'assistant',text:'answer two'}]};
        chats.push(c); current=c; draw();
        const rail=document.getElementById('timeline');
        const ticks=[...rail.children];
        const count=ticks.length===2 && ticks[1].classList.contains('active');
        showTurnPreview(1);
        const card=document.getElementById('turn-preview');
        const shown=!card.hidden &&
          card.querySelector('.preview-user').textContent==='second' &&
          card.querySelector('.preview-assistant').textContent==='answer two';
        card.querySelector('.preview-bookmark').click();
        const marked=c.messages[2].bookmarked===true &&
          document.getElementById('timeline').children[1].classList.contains('bookmarked');
        hideTurnPreview();
        const limit=parseFloat(rail.style.maxHeight);
        const fitted=limit>0 && limit<=document.getElementById('messages').clientHeight;
        return [count,shown,marked,card.hidden,fitted];
      })()`),[true,true,true,true,true])
      assert.deepEqual(await run(`(() => {
        const chat=current, first=chats.find(c=>c!==chat);
        const id=ensureChatId(chat), firstId=ensureChatId(first);
        openChatById(id);
        const byId=current===chat && id.length>4 &&
          chatLink(chat)==='freehand://chat/'+encodeURIComponent(id);
        const previous=running;
        running=chat;
        renderPicker();
        const midTurn=!document.getElementById('model').disabled &&
          !document.getElementById('effort').disabled;
        running=previous;
        renderPicker();
        openChatById(firstId);
        const switched=current===first;
        openChatById('missing-chat');
        return [byId,switched,
          document.getElementById('status').textContent==='Chat link not found',midTurn];
      })()`),[true,true,true,true])
      assert.deepEqual(await run(`(() => {
        const chat=current;
        archivedView=false;
        document.getElementById('archived').classList.remove('active');
        select(chat);
        const rowFor=()=>[...document.querySelectorAll('.project-group .thread')]
          .find(r=>r._chat===chat);
        chat.title='چت فارسی';
        running=chat; sidebar();
        let row=rowFor();
        const slot=row.querySelector('.thread-status').getBoundingClientRect();
        const titleBox=row.querySelector('.thread-title').getBoundingClientRect();
        const rowBox=row.getBoundingClientRect();
        const spinnerFa=row.classList.contains('running') &&
          getComputedStyle(row.querySelector('.thread-status'),'::before').animationName==='thread-spin' &&
          slot.left >= titleBox.right - 1 && slot.right <= rowBox.right;
        chat.title='English chat';
        sidebar();
        row=rowFor();
        const slot2=row.querySelector('.thread-status').getBoundingClientRect();
        const titleBox2=row.querySelector('.thread-title').getBoundingClientRect();
        const spinnerEn=row.classList.contains('running') &&
          getComputedStyle(row.querySelector('.thread-status'),'::before').animationName==='thread-spin' &&
          slot2.left >= titleBox2.right - 1 &&
          slot2.right <= row.getBoundingClientRect().right;
        running=null;
        const other=chats.find(c=>c!==chat);
        if (other) select(other);
        chat.unread=true; sidebar();
        row=rowFor();
        const dotSlot=row.querySelector('.thread-status').getBoundingClientRect();
        const dotTitle=row.querySelector('.thread-title').getBoundingClientRect();
        const dot=row.classList.contains('unread') &&
          getComputedStyle(row.querySelector('.thread-status'),'::after').backgroundColor==='rgb(255, 255, 255)' &&
          dotSlot.left >= dotTitle.right - 1 &&
          dotSlot.right <= row.getBoundingClientRect().right;
        select(chat);
        const cleared=!chat.unread && !rowFor().classList.contains('unread');
        return [spinnerFa,spinnerEn,dot,cleared];
      })()`),[true,true,true,true])
      const oldDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:["/System/Applications/TextEdit.app"]});
      try {
        assert.equal(await run("api.computer().then(s => s.name)"), "");
        assert.equal(await run("api.computer('auto').then(s => s.auto)"), true);
        assert.equal(await run("api.computer().then(s => s.auto)"), true);
        assert.equal(await run("api.computer().then(s => s.cursor)"), true);
        assert.equal(await run("api.computer('cursor').then(s => s.cursor)"), false);
        assert.equal(await run("api.computer('choose').then(s => s.name)"), "TextEdit");
        assert.equal(await run("api.computer().then(s => s.cursor)"), false);
        assert.equal(await run("api.computer('screen').then(s => s.screen)"), true);
        assert.equal(await run("api.computer('off').then(s => s.name)"), "");
      } finally {
        dialog.showOpenDialog = oldDialog;
      }
      assert.deepEqual(await run(`(() => {
        if (!document.getElementById('computer-choose')) throw Error('Computer Use settings missing');
        const pop=document.getElementById('settings-pop');
        const btn=document.getElementById('settings');
        localStorage.setItem('swapSendKeys','0');
        btn.click();
        document.getElementById('progress-off').click();
        if (progressEnabled || localStorage.getItem('progressUpdates') !== '0') throw Error('Progress off');
        document.getElementById('progress-on').click();
        if (!progressEnabled || localStorage.getItem('progressUpdates') !== '1') throw Error('Progress on');
        const popRect=pop.getBoundingClientRect();
        for (const item of pop.querySelectorAll('.setting small, .setting-head')) {
          const rect = item.getBoundingClientRect();
          if (item.scrollWidth > item.clientWidth || rect.right > popRect.right || rect.bottom > popRect.bottom)
            throw Error('Settings content overflow: ' + item.textContent);
        }
        const btnRect=btn.getBoundingClientRect();
        const anchored=popRect.width===252 &&
          Math.abs((popRect.right-63-5)-(btnRect.left+btnRect.width/2))<1;
        const opened=pop.classList.contains('open') &&
          btn.getAttribute('aria-expanded')==='true' &&
          document.getElementById('send-queue').classList.contains('active') &&
          anchored;
        document.getElementById('send-steer').click();
        const steer=document.getElementById('send-steer').classList.contains('active') &&
          localStorage.getItem('swapSendKeys')==='1' && pop.classList.contains('open');
        document.body.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true}));
        const outsideClosed=!pop.classList.contains('open') &&
          btn.getAttribute('aria-expanded')==='false';
        btn.click();
        window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
        const escClosed=!pop.classList.contains('open');
        btn.click();
        btn.click();
        const toggled=!pop.classList.contains('open');
        return [opened,steer,outsideClosed,escClosed,toggled];
      })()`),[true,true,true,true,true])
      assert.deepEqual(await run(`(async () => {
        const chat=current;
        const before=Array.isArray(chat.sources)?chat.sources.length:0;
        const web = args => sourceFromToolEvent({type:'tool_start',name:'bash',args});
        if(web({command:"search web",query:"local"}) || web({source_url:"file:///private"}))
          throw Error("Inferred or unsafe web source");
        const source = web({search_query:'smoke',source_url:'https://example.com'});
        if(source.title !== 'Web search · smoke') throw Error("Missing web metadata");
        addSource(chat,source);
        addSource(chat,{type:'clipboard',title:'clipboard-smoke.png',detail:'Clipboard image'});
        renderSources();
        const rows=[...document.querySelectorAll('#source-list .source-row')];
        const first=rows[0];
        const hasIcon=!!first?.querySelector('img');
        const title=first?.querySelector('.source-title')?.textContent||'';
        document.getElementById('all').click();
        const dialogOpen=document.getElementById('sources-dialog').open;
        const allCount=document.querySelectorAll('#sources-all .source-row,#sources-all .source-tile').length;
        const groups=[...document.querySelectorAll('#sources-all .source-group-title')].map(n=>n.textContent);
        const opens=typeof openSource==='function'&&sourceOpenable({url:'https://example.com'})&&sourceOpenable({path:'/tmp/a.png'})&&!sourceOpenable({});
        document.getElementById('sources-close').click();
        const closed=!document.getElementById('sources-dialog').open;
        await refreshChanges(chat);
        const statsHidden=document.getElementById('change-stats').hidden;
        const changeTitle=document.getElementById('change-row').title;
        chat.sources.splice(before);
        renderSources();
        return [rows.length>=2,hasIcon,title,dialogOpen,allCount>=2,closed,statsHidden,
          /Not a Git repository/i.test(changeTitle),groups.length===2,opens];
      })()`),[true,true,'clipboard-smoke.png',true,true,true,true,true,true,true])
      assert.deepEqual(await run(`(() => {
        const now=Date.now();
        usageSamples.rolling=[[now-3600e3,10],[now,20]];
        usageSamples.weekly=[[now-3600e3,10],[now,10.4]];
        usageSamples.monthly=[[now-3600e3,50],[now,51]];
        const hit=usageForecast('rolling',{percent:70,status:'ok',resetsAt:new Date(now+4*3600e3).toISOString()},now);
        const safe=usageForecast('weekly',{percent:40,status:'ok',resetsAt:new Date(now+6*24*3600e3).toISOString()},now);
        const monthly=usageForecast('monthly',{percent:60,status:'ok',resetsAt:new Date(now+20*24*3600e3).toISOString()},now);
        return [hit.text==='Limit in 3h · 1h before reset'&&hit.rate==='10%/h'&&hit.hint==='10%/h of this limit',safe.text==='Safe · ≈2% left by reset'&&safe.rate==='0.4%/h',monthly.text==='Limit in 1d 16h · 18d 8h before reset'&&monthly.rate==='1%/h',usageForecast('rolling',{percent:100,status:'rate-limited',resetsAt:null},now).text===''&&usageForecast('rolling',{percent:100,status:'rate-limited',resetsAt:null},now).rate===''];
      })()`),[true,true,true,true]);
      assert.deepEqual(await run(`(async () => {
        const area=document.getElementById('messages'),btn=document.getElementById('scroll-bottom');
        const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
        const hasImg=!!btn.querySelector('img');
        const filler=document.createElement('div');filler.style.height='3000px';area.append(filler);
        await wait(60);area.scrollTop=0;updateScrollBottom();await wait(50);
        const shown=!btn.hidden;
        const realScrollTo=area.scrollTo.bind(area);
        area.scrollTo=(opts)=>{area.scrollTop=opts.top;area.dispatchEvent(new Event('scroll'));};
        btn.click();
        await wait(50);
        const gap=area.scrollHeight-area.scrollTop-area.clientHeight;
        area.scrollTo=realScrollTo;
        filler.remove();area.scrollTop=area.scrollHeight;updateScrollBottom();
        return [hasImg,shown,gap<=48,btn.hidden];
      })()`),[true,true,true,true]);
      assert.deepEqual(await run(`(() => {
        const area=document.getElementById('messages');
        const before=current.messages.length;
        current.messages.push({role:'assistant',text:Array(400).fill('long message line').join('\\n')});
        messages(true);
        area.scrollTop=500;
        const keep=area.scrollTop;
        messages(false);
        const after=area.scrollTop;
        current.messages.length=before;messages(true);
        return [keep>0,Math.abs(after-keep)<=2];
      })()`),[true,true]);
      assert.deepEqual(await run(`(() => {
        const area=document.getElementById('messages');
        const before=current.messages.length;
        current.messages.push({role:'user',text:'anchor start'},{role:'assistant',text:Array(200).fill('anchored line').join('\\n')},{role:'assistant',text:Array(200).fill('later line').join('\\n')});
        messages(true);
        area.scrollTop=700;
        const areaRect=area.getBoundingClientRect();
        const visible=[...area.children].find(el=>el.getBoundingClientRect().bottom>areaRect.top+50);
        const index=visible.dataset.msg;
        const beforeTop=visible.getBoundingClientRect().top-areaRect.top;
        current.messages[before].text+='\\n'+Array(20).fill('added above').join('\\n');
        messages(false);
        const after=area.querySelector('.message[data-msg="'+index+'"]');
        const afterTop=after.getBoundingClientRect().top-area.getBoundingClientRect().top;
        current.messages.length=before;
        messages(true);
        return [Math.abs(beforeTop-afterTop)<=2];
      })()`),[true]);
      assert.deepEqual(await run(`(async () => {
        const area=document.getElementById('messages');
        const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
        const before=current.messages.length;
        const icon=${JSON.stringify(path.join(__dirname, "..", "assets", "icon.png"))};
        current.messages.push({role:'assistant',text:'![icon]('+icon+')'});
        messages(true);
        for(let i=0;i<50;i++){
          const img=area.querySelector('.markdown-image');
          if(img&&img.src&&img.naturalWidth&&img.style.aspectRatio) break;
          await wait(50);
        }
        const first=area.querySelector('.markdown-image');
        const h1=first?first.getBoundingClientRect().height:0;
        messages(false);
        const second=area.querySelector('.markdown-image');
        const h2=second?second.getBoundingClientRect().height:0;
        const reserved=!!second&&second.style.aspectRatio!==''&&second.style.width!=='';
        const same=!!first&&first===second;
        await wait(150);
        const h3=second?second.getBoundingClientRect().height:0;
        current.messages.length=before;
        messages(true);
        return [h1>0,reserved,Math.abs(h1-h2)<=1,Math.abs(h1-h3)<=1,same];
      })()`),[true,true,true,true,true]);
      assert.deepEqual(await run(`(() => {
        const area=document.getElementById('messages');
        const before=current.messages.length;
        current.messages.push({role:'user',text:'stable user'},{role:'assistant',text:'stable reply'},{role:'assistant',text:''});
        messages(true);
        const userNode=area.querySelector('.message[data-msg="'+before+'"]');
        const replyNode=area.querySelector('.message[data-msg="'+(before+1)+'"]');
        const liveNode=area.querySelector('.message[data-msg="'+(before+2)+'"]');
        current.messages[before+2].text='streaming update';
        messages(false);
        const nextUser=area.querySelector('.message[data-msg="'+before+'"]');
        const nextReply=area.querySelector('.message[data-msg="'+(before+1)+'"]');
        const nextLive=area.querySelector('.message[data-msg="'+(before+2)+'"]');
        const kept=nextUser===userNode && nextReply===replyNode && nextLive!==liveNode;
        const updated=nextLive.querySelector('.body').textContent==='streaming update';
        const count=area.children.length===before+3;
        current.messages.length=before;
        messages(true);
        return [kept,updated,count,area.children.length===before];
      })()`),[true,true,true,true]);
      assert.deepEqual(await run(`(() => {
        const fa='Checkpoint و Rewind هر نوبت — برگشتن به قبل از یک پیام، هم در چت و هم برگرداندن تغییرات فایل‌ها. این رو توضیح بده';
        const before=current.messages.length;
        current.messages.push({role:'user',text:fa},{role:'user',text:'plain English message'},{role:'user',text:'۱۲۳'});
        messages(true);
        const els=[...document.querySelectorAll('#messages .message.user')].slice(-3);
        const dirs=els.map(e=>e.dir);
        current.messages.length=before;messages(true);
        return [textDirection(fa)==='rtl',textDirection('plain English')==='ltr',textDirection('۱۲۳')==='auto',dirs.join(',')==='rtl,ltr,auto'];
      })()`),[true,true,true,true]);
      assert.deepEqual(await run(`(() => {
        const box=document.querySelector('textarea');
        const fire=()=>box.dispatchEvent(new Event('input',{bubbles:true}));
        box.value='Checkpoint و Rewind هر نوبت — برگشتن به قبل از یک پیام';fire();
        const fa=box.dir;
        box.value='plain english draft';fire();
        const en=box.dir;
        box.value='';fire();
        return [fa==='rtl',en==='ltr'];
      })()`),[true,true]);
      assert.deepEqual(await run(`(() => {
        const before=current.messages.length;
        current.messages.push({role:'user',text:'one'},{role:'assistant',text:'two'},{role:'user',text:'three'});
        messages(true);
        const btns=[...document.querySelectorAll('#messages .message.user .meta button.rewind')];
        const last=btns.at(-1);
        const titled=btns.length===2&&last.title.includes('Rewind chat');
        window.confirm=()=>false;
        last.click();
        const intact=current.messages.length===before+3;
        current.messages.length=before;messages(true);
        return [titled,intact];
      })()`),[true,true]);
      assert.deepEqual(await run(`(() => {
        const a={id:'draft-smoke-a'},b={id:'draft-smoke-b'};
        drafts.delete('draft-smoke-a');drafts.delete('draft-smoke-b');
        box.value='نیمه‌کاره draft';
        attachments=[{kind:'image',name:'p.png',type:'image/png',data:'QUJD'},{kind:'file',name:'notes.txt',path:'/tmp/notes.txt',size:12},{kind:'folder',name:'src',path:'/tmp/src'}];
        saveDraft(a);
        const saved=JSON.parse(localStorage.getItem('chat-drafts')||'{}')['draft-smoke-a'];
        box.value='';attachments=[];
        restoreDraft(a);
        const restored=box.value==='نیمه‌کاره draft'&&attachments.length===3&&attachments[0].data==='QUJD'&&attachments[1].name==='notes.txt';
        restoreDraft(b);
        const empty=box.value===''&&attachments.length===0;
        drafts.clear();loadDrafts();restoreDraft(a);
        const persisted=box.value==='نیمه‌کاره draft'&&attachments.length===3;
        drafts.delete('draft-smoke-a');drafts.delete('draft-smoke-b');persistDrafts();
        return [!!saved&&saved.text==='نیمه‌کاره draft'&&saved.attachments.length===3,restored,empty,persisted];
      })()`),[true,true,true,true]);
      assert.deepEqual(await run(`(() => {
        const box=document.querySelector('textarea');
        const menu=document.getElementById('skill-menu');
        box.value='$';box.setSelectionRange(1,1);
        renderSkillMenu([{name:'smoke-skill',description:'Smoke description',scope:'user'}],'',{start:0,end:1});
        const item=menu.querySelector('.skill-item');
        const style=item?getComputedStyle(item):null;
        const opened=!menu.hidden&&menu.querySelectorAll('.skill-item').length===1&&menu.textContent.includes('smoke-skill');
        const styled=!!style&&style.textAlign==='left'&&style.alignItems==='center'&&style.flexDirection==='row'&&parseFloat(style.height)>=44&&!!menu.querySelector('.skill-icon svg')&&!!menu.querySelector('.skill-desc')&&menu.querySelector('.skill-source')?.textContent==='From user';
        const enter=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});
        box.dispatchEvent(enter);
        const chosen=box.value==='$smoke-skill '&&menu.hidden&&enter.defaultPrevented;
        box.value='';syncBoxDir();resize();
        return [opened,chosen,styled];
      })()`),[true,true,true]);
      assert.deepEqual(await run(`(async () => [Array.isArray(await window.api.listSkills(''))])()`),[true]);
      app.exit(0);
    } catch (e) {
      console.error(e);
      app.exit(1);
    }
  });
});
setTimeout(() => app.exit(2), 90000);
require("../main.js");
