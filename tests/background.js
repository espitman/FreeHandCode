// Run under Electron with Accessibility granted. Only use disposable local windows.
const {app, BrowserWindow, clipboard} = require('electron')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const run = require('node:util').promisify(require('node:child_process').execFile)
const temp = fs.mkdtempSync(path.join(app.getPath('temp'), 'fh-bg-'))
app.setPath('userData',temp)
app.whenReady().then(async () => {
  app.setAccessibilitySupportEnabled(true)
  const create = async (title,x) => {
    const win = new BrowserWindow({x,y:130,width:370,height:270,show:false})
    await win.loadURL('data:text/html,' + encodeURIComponent(
      '<title>'+title+'</title><textarea aria-label="Draft">old</textarea><button onclick="this.textContent=\'Done\'">Send</button>'))
    win.showInactive()
    return win
  }
  const first = await create('Background fixture',40)
  const other = await create('Other fixture',450)
  await new Promise(resolve=>setTimeout(resolve,500))
  const before = await clipboard.readText()
  let selection
  async function use(action,args={}) {
    const child = run(path.resolve(__dirname,'../core/computer-use'),[],{timeout:15000})
    child.child.stdin.end(JSON.stringify({action,selection,cursor:true,...args,path:path.resolve(process.execPath,'../../..')}))
    const result = JSON.parse((await child).stdout)
    assert(!BrowserWindow.getFocusedWindow(),action+' stole focus')
    assert(!result.cursorAt)
    if (!result.foregroundRequired) assert(!result.error,result.error)
    return result
  }
  assert((await use('activate')).background)
  const list = await use('windows')
  assert.equal(list.pid, process.pid)
  selection = (await use('focus_window',list.windows.find(w=>w.label==='Background fixture'))).selection
  assert(selection)
  const view = await use('inspect')
  assert.equal(view.snapshot.title,'Background fixture')
  const field = view.items.find(i=>i.role==='AXTextArea')
  assert(field)
  const text = 'سلام Background'
  const edit = await use('paste',{...field,text,snapshot:view.snapshot})
  assert(edit.verified, JSON.stringify(edit))
  assert.equal(await first.webContents.executeJavaScript('document.querySelector("textarea").value'),text)
  assert((await clipboard.readText()) === before, "Clipboard changed")
  assert.equal(await other.webContents.executeJavaScript('document.querySelector("textarea").value'),'old')
  assert((await use('key',{key:'return'})).foregroundRequired)
  assert((await use('click',{x:1,y:1})).foregroundRequired)
  assert((await use('press',{label:'Send',pending:{...view.snapshot,text}})).performed)
  assert((await use('inspect',{query:'Done'})).items.length)
  console.log('Background window, input, clipboard, focus and press passed')
}).then(()=>app.exit(0)).catch(e=>{console.error(e);app.exit(1)})
app.on('quit',()=>fs.rmSync(temp,{recursive:true,force:true}))
