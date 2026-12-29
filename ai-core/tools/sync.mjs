// Copies ai-core into an application, or checks that the copy there is unchanged.
//
//   node ai-core/tools/sync.mjs python <folder> [--check]
//   node ai-core/tools/sync.mjs ts <folder> [--check] [--imports ts|js|none]
//
// The folder gets the library and MANIFEST.json with the version and the hash of every file. An
// application's tests compare the files with the manifest, so an edit made in the copy is noticed.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const [language, folder, ...flags] = process.argv.slice(2)
const option = name => (flags.includes(name) ? (flags[flags.indexOf(name) + 1] ?? '') : null)
if (!['python', 'ts'].includes(language) || !folder) {
  console.error('usage: node ai-core/tools/sync.mjs python|ts <folder> [--check] [--imports ts|js|none]')
  process.exit(2)
}

// Git may turn line ends into CRLF on Windows; the hash must not depend on that.
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const hash = text => createHash('sha256').update(text).digest('hex')

function source() {
  const files = {}
  const add = (from, to, keep) => {
    for (const name of readdirSync(join(root, from)).sort()) if (keep(name)) files[to + name] = read(join(root, from, name))
  }
  if (language === 'python') {
    add('python/ai_core', '', name => name.endsWith('.py'))
    add('contract', 'contract/', name => name.endsWith('.json'))
    return files
  }
  add('ts/src', '', name => name.endsWith('.ts'))
  const imports = option('--imports') ?? 'ts'
  if (imports !== 'ts') for (const name in files) files[name] = files[name].replaceAll(/(from '\.\/[\w-]+)\.ts'/g, imports === 'js' ? "$1.js'" : "$1'")
  return files
}

const files = source()
const manifest = {
  note: 'A copy of ai-core from Bahrom787/ai-code-editor. Do not edit here: change ai-core/ there and run tools/sync.mjs.',
  version: read(join(root, 'VERSION')).trim(),
  files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, hash(text)])),
}
files['MANIFEST.json'] = `${JSON.stringify(manifest, null, 2)}\n`

const target = resolve(folder)
const present = () => (existsSync(target) ? readdirSync(target, { recursive: true }).map(n => String(n).replaceAll('\\', '/')).filter(n => /\.(py|ts|json)$/.test(n)) : [])
const wrong = [
  ...Object.keys(files).filter(name => !existsSync(join(target, name)) || read(join(target, name)) !== files[name]),
  ...present().filter(name => !(name in files)).map(name => `${name} (not part of ai-core)`),
]

if (flags.includes('--check')) {
  if (wrong.length) {
    console.error(`${folder} differs from ai-core ${manifest.version}:\n  ${wrong.join('\n  ')}\nRun: node ai-core/tools/sync.mjs ${language} ${folder}`)
    process.exit(1)
  }
  console.log(`${folder}: ai-core ${manifest.version}, unchanged`)
} else {
  // Files of an older version that no longer exist go away; nothing else in the folder is touched.
  const old = join(target, 'MANIFEST.json')
  if (existsSync(old)) for (const name of Object.keys(JSON.parse(read(old)).files ?? {})) if (!(name in files) && /^[\w./-]+$/.test(name) && !name.includes('..')) rmSync(join(target, name), { force: true })
  mkdirSync(join(target, language === 'python' ? 'contract' : '.'), { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(target, name), text)
  console.log(`${folder}: ai-core ${manifest.version}, ${Object.keys(files).length - 1} files`)
}
