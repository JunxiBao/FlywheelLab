import { readdirSync, statSync, readFileSync, renameSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const root = resolve('dist')
const files = readdirSync(root, { recursive: true }).filter((f) => statSync(join(root, f)).isFile())
for (const name of ['index.html', 'mark.svg', '_headers', 'flywheel.mp4', 'flywheel.webp'])
  assert(files.includes(name), name)
const html = readFileSync(join(root, 'index.html'), 'utf8')
for (const [, path] of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) assert(files.includes(path), path)
assert(files.some((f) => /^assets\/video\.worker-.*\.js$/.test(f)))
for (const f of files) {
  assert(
    !f.includes('..') &&
      (f.startsWith('assets/') ||
        ['index.html', 'mark.svg', '_headers', 'flywheel.mp4', 'flywheel.webp'].includes(f)),
    f,
  )
  assert(statSync(join(root, f)).size < 25 * 1024 * 1024, f)
}
const target = resolve('../FlywheelLab-Cloudflare-Pages.zip'),
  temp = resolve('../.pages-' + process.pid + '.zip')
execFileSync('zip', ['-Xq', temp, ...files], { cwd: root })
execFileSync('unzip', ['-tq', temp])
const packed = execFileSync('unzip', ['-Z1', temp], { encoding: 'utf8' }).trim().split('\n')
assert.deepEqual(packed.sort(), files.sort())
renameSync(temp, target)
console.log(relative(process.cwd(), target), files.length + ' files', statSync(target).size + ' bytes')
