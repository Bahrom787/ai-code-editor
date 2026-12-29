// Builds check-ai.cmd, the one file a person downloads and opens, and check-ai.zip around it.
//
//   node ai-core/kit/build.mjs --aether <checkout> --grow <checkout> [--check] [--zod <module>]
//
// Aether's and UpgradeMyself's own code goes in, from the commits in sources.json. `--check` compares
// the committed files with a new build. Needs esbuild and zod: npm install --no-save in this folder.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const value = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const roots = { aether: resolve(value('--aether')), grow: resolve(value('--grow')) }
const pinned = JSON.parse(readFileSync(join(here, 'sources.json'), 'utf8'))
const recorded = JSON.parse(readFileSync(join(here, 'requests.json'), 'utf8'))

for (const name of ['aether', 'grow']) {
  const at = execFileSync('git', ['-C', roots[name], 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (at !== pinned[name].commit) throw new Error(`${name}: ${at}, but sources.json says ${pinned[name].commit}`)
}

const paths = {
  name: 'paths',
  setup(b) {
    // Aether shows its texts in Russian and Uzbek; here only its error codes are used.
    b.onResolve({ filter: /^\.\/(ru|uz)$/ }, a => (a.importer.replaceAll('\\', '/').endsWith('shared/i18n/index.ts') ? { path: a.path, namespace: 'empty' } : undefined))
    b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'export const RU = {}, UZ = {}' }))
    b.onResolve({ filter: /^#(aether|grow)\// }, a => ({ path: join(roots[a.path.slice(1, a.path.indexOf('/'))], a.path.slice(a.path.indexOf('/') + 1)) }))
    b.onResolve({ filter: /^@shared\// }, a => ({ path: join(roots.aether, 'src', `${a.path.slice(1)}${a.path === '@shared/i18n' ? '/index' : ''}.ts`) }))
    b.onResolve({ filter: /^@system\/core/ }, a => ({ path: join(roots.grow, 'packages/core/src', a.path === '@system/core' ? 'index.ts' : 'ai-core/index.ts') }))
    b.onResolve({ filter: /^zod$/ }, () => ({ path: value('--zod') ? resolve(value('--zod')) : fileURLToPath(import.meta.resolve('zod')) }))
  },
}
const version = readFileSync(join(here, '../VERSION'), 'utf8').trim()
const commits = { aether: pinned.aether.commit, upgrademyself: pinned.grow.commit, ...Object.fromEntries(Object.entries(recorded).map(([k, v]) => [k, v.commit])) }
const { outputFiles } = await build({
  entryPoints: [join(here, 'main.mjs')], bundle: true, write: false, platform: 'node', format: 'esm', target: 'node20', charset: 'utf8', legalComments: 'eof', plugins: [paths],
  define: { KIT: JSON.stringify({ version, commits }) }, logLevel: 'warning', absWorkingDir: here,
})
// Paths in esbuild's comments depend on where the checkouts are.
const program = outputFiles[0].text.replace(/^\/\/ (\.\.\/|\/|[A-Z]:).*$/gm, '//')
const text = `${readFileSync(join(here, 'head.cmd'), 'utf8')}//==PROGRAM==\n${program}`.replace(/\r?\n/g, '\r\n')

/** A zip with one file. The date is fixed, so the same program gives the same archive. */
function zip(name, content) {
  const data = Buffer.from(content)
  const packed = deflateRawSync(data, { level: 9 })
  const common = Buffer.alloc(26)
  common.writeUInt16LE(20, 0)
  common.writeUInt16LE(0x800, 2)
  common.writeUInt16LE(8, 4)
  common.writeUInt32LE(0x5d9d0000, 6) // 29.12.2026
  common.writeUInt32LE(crc32(data), 10)
  common.writeUInt32LE(packed.length, 14)
  common.writeUInt32LE(data.length, 18)
  common.writeUInt16LE(name.length, 22)
  const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, Buffer.from(name), packed])
  const central = Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), common, Buffer.alloc(14), Buffer.from(name)])
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06')
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(local.length, 16)
  return Buffer.concat([local, central, end])
}
const files = { cmd: join(here, '../check-ai.cmd'), zip: join(here, '../check-ai.zip') }
if (args.includes('--check')) {
  const lf = s => s.replaceAll('\r\n', '\n')
  const archive = readFileSync(files.zip)
  const inside = inflateRawSync(archive.subarray(30 + archive.readUInt16LE(26), 30 + archive.readUInt16LE(26) + archive.readUInt32LE(18))).toString()
  if (lf(readFileSync(files.cmd, 'utf8')) !== lf(text) || inside !== text) throw new Error('check-ai.cmd or check-ai.zip is not what these sources give: build them again')
  console.log('check-ai.cmd and check-ai.zip: up to date')
} else {
  writeFileSync(files.cmd, text)
  writeFileSync(files.zip, zip('check-ai.cmd', text))
  console.log(`check-ai.cmd ${Math.round(text.length / 1024)} KB, version ${version}`)
}
