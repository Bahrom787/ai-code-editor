// Writes ts/src/contract.ts from contract/*.json. `--check` fails when it is out of date.
import { readFileSync, writeFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const read = name => JSON.stringify(JSON.parse(readFileSync(new URL(`contract/${name}.json`, root), 'utf8')), null, 1)
const names = ['providers', 'messages', 'classify', 'secrets', 'routing']
const text = `// Generated from contract/*.json by tools/generate.mjs. Do not edit.\n/* eslint-disable */\n${names.map(n => `export const ${n} = ${read(n)} as const`).join('\n\n')}\n`
const target = new URL('ts/src/contract.ts', root)
if (process.argv.includes('--check')) {
  // Git on Windows may have turned line ends into CRLF.
  if (readFileSync(target, 'utf8').replaceAll('\r\n', '\n') !== text) {
    console.error('ts/src/contract.ts is out of date: run node ai-core/tools/generate.mjs')
    process.exit(1)
  }
} else writeFileSync(target, text)
