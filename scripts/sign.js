// Keep the local app identity stable across rebuilds when a development certificate is available.
const {execFileSync} = require('node:child_process')
const app = 'dist/FreeHand Code-darwin-arm64/FreeHand Code.app'
const identities = execFileSync('/usr/bin/security', ['find-identity','-v','-p','codesigning'], {encoding:'utf8'})
const developers = [...identities.matchAll(/\b([A-F0-9]{40}) "Apple Development:/gi)]
const identity = process.env.FREEHAND_SIGN_IDENTITY || (developers.length === 1 ? developers[0][1] : '-')
if (identity === '-') {
  const installed = '/Applications/FreeHand Code.app'
  if (require('node:fs').existsSync(installed)) {
    const info = require('node:child_process').spawnSync('/usr/bin/codesign',['-dv',installed],{encoding:'utf8'})
    if (!info.stderr.includes('Signature=adhoc')) throw Error('Set FREEHAND_SIGN_IDENTITY to preserve the installed signing identity')
  }
  console.warn('Using ad hoc signing. macOS may require new privacy approvals.')
}
function sign(file, ...options) {
  execFileSync('/usr/bin/codesign',['--force','--timestamp=none','--sign',identity,...options,file],{stdio:'inherit'})
}
sign(app + '/Contents/Resources/app/core/computer-use','--identifier','local.freehandcode.desktop.computer-use')
sign(app,'--deep')
