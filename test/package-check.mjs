import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const text = name => readFile(join(root, name), 'utf8')
const manifest = JSON.parse(await text('package.json'))
const cache = await mkdtemp(join(tmpdir(), 'autospace-pack-'))
try {
  // Prefer the npm CLI that launched the test. Direct Node invocations also work.
  const cli = process.env.npm_execpath ?? (process.platform === 'win32'
    ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : undefined)
  const args = ['pack', '--dry-run', '--json', '--offline', '--ignore-scripts', '--cache', cache]
  const report = execFileSync(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args, { cwd: root, encoding: 'utf8' })
  const [packed] = JSON.parse(report)
  assert.equal(packed.version, manifest.version)
  const files = new Set(packed.files.map(file => file.path))
  function included(path, from) {
    assert.ok(files.has(path) || [...files].some(file => file.startsWith(`${path}/`)), `${from} references unpackaged ${path}`)
  }
  for (const path of [manifest.icon, manifest.dsh.bundle.patch, ...Object.values(manifest.exports)]) {
    if (!path.includes('*')) included(posix.normalize(path), 'manifest')
  }
  const docs = new Set([...files].filter(path => path.endsWith('.md')))
  for (const guide of ['README.md', 'README.en.md', 'docs/DESIGN.md']) included(guide, 'release guides')
  for (const locale of ['en', 'zh']) {
    const metadata = `locale/${locale}.json`
    included(metadata, 'manifest')
    const { meta } = JSON.parse(await text(metadata))
    assert.ok(meta.title && meta.description, `Missing ${locale} metadata`)
    included(meta.detail, metadata)
  }
  for (const doc of docs) {
    const source = await text(doc)
    for (const match of source.matchAll(/\]\(([^)\s]+)\)|<img\s[^>]*?src="([^"]+)"/g)) {
      const target = (match[1] ?? match[2]).split('#')[0]
      if (target && !/^[a-z][a-z+.-]*:/i.test(target)) included(posix.join(posix.dirname(doc), target), doc)
    }
  }
  console.log(`Package OK: ${packed.name}@${packed.version}, ${files.size} files, ${docs.size} Markdown documents and their local links verified`)
} finally {
  await rm(cache, { recursive: true, force: true })
}
