// Run separately on a Mac with Accessibility permission and an unlocked desktop.
const {app, BrowserWindow} = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const run = require('node:util').promisify(require('node:child_process').execFile)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const temp = fs.mkdtempSync(path.join(app.getPath('temp'), 'fh-window-'))
app.setPath('userData', temp)
async function use(action, args = {}, negative = false) {
  const child = run(path.resolve(__dirname, '../core/computer-use'), [], {timeout: 15000})
  child.child.stdin.end(JSON.stringify({action, ...args, path:path.resolve(process.execPath, '../../..')}))
  const result = JSON.parse((await child).stdout)
  assert.equal(!!result.error, negative, result.error || action)
  return result
}
async function fixture(title) {
  const win = new BrowserWindow({width:460,height:320})
  await win.loadURL('data:text/html,' + encodeURIComponent(`<title>${title}</title>
    <textarea aria-label="Draft">old</textarea><input type="password" value="hiddenSecret">
    <button onclick="this.textContent='Sent'">Send</button><button>Repeat</button><button>Repeat</button>
    <button disabled>Disabled</button>`))
  return win
}
app.whenReady().then(async () => {
  app.setAccessibilitySupportEnabled(true)
  const first = await fixture('First fixture')
  const second = await fixture('Second fixture')
  await wait(500)
  const select = async label => {
    const list = await use('windows')
    assert.equal(list.pid, process.pid)
    const row = list.windows.find(item => item.label === label)
    assert.ok(row)
    await use('focus_window', row)
  }
  await select('First fixture')
  const {snapshot, items} = await use('inspect')
  assert.equal(snapshot.title,'First fixture')
  assert(!JSON.stringify(items).includes('hiddenSecret'))
  await use('press',{label:'Repeat'},true)
  await use('press',{label:'Disabled'},true)
  await select('Second fixture')
  assert.match((await use('press',{snapshot,label:'Send'},true)).error,/Window changed/)
  first.minimize()
  await wait(650)
  await select('First fixture')
  assert(!first.isMinimized())
  await first.webContents.executeJavaScript(`
    const transcript = document.createElement('section')
    transcript.innerHTML = '<p>History</p>'.repeat(1300)
    document.body.prepend(transcript)
  `)
  await wait(400)
  const longView = await use('inspect',{query:'AXTextArea'})
  assert(longView.truncated && longView.items.length === 1)
  await first.webContents.executeJavaScript("document.querySelector('section').remove()")
  // Establish the foreground fixture explicitly. The helper no longer activates it.
  const editor = async () => {
    first.focus()
    await wait(200)
    return (await use('inspect',{query:'AXTextArea'})).items[0]
  }
  const typed = await use('type',{cursor:true,...await editor(),text:'سلام Hello'})
  assert(typed.verified && (typed.background ? !typed.cursorAt : typed.cursorAt.length === 2))
  const text = 'تست\n' + 'Long draft '.repeat(60)
  const filled = await use('paste',{cursor:true,cursorFrom:typed.cursorAt,...await editor(),text})
  assert(filled.verified)
  const pending = {...filled.snapshot,text}
  await use('press',{pending:{...pending,text:text+'!'},label:'Send'},true)
  const pressed = await use('press',{cursor:true,pending,index:999,label:'Send'})
  assert.equal(pressed.performed,'press')
  assert.equal(!!pressed.cursorAt,!pressed.background)
  await wait(250)
  assert((await use('inspect',{query:'Sent'})).items.length)
  assert.equal(await second.webContents.executeJavaScript('document.querySelector("textarea").value'),'old')
  app.hide()
  await wait(350)
  const connected = await use('activate', {cursor:true})
  assert(connected.background && app.isHidden())
  assert((await use('inspect',{cursor:true})).background)
  for (const action of ['key','click']) {
    assert((await use(action,{key:'return',cursor:true},true)).foregroundRequired)
  }
  assert(app.isHidden())
  console.log('Window and verified input checks passed')
}).catch(e => { console.error(e); process.exitCode = 1 }).finally(() => app.exit(process.exitCode || 0))
app.on('quit', () => fs.rmSync(temp,{recursive:true,force:true}))
