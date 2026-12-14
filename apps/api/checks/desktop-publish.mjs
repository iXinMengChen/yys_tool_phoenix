// Offline checks: real filesystem in an isolated temporary directory, no DB/network/env.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire, Module } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'

const env = { desktopPublish: null }
function load(relativePath) {
  const filename = fileURLToPath(new URL(relativePath, import.meta.url))
  const require = createRequire(filename)
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true, emitDecoratorMetadata: true },
  }).outputText
  const mod = new Module(filename)
  mod.paths = require.resolve.paths('@nestjs/common')
  mod.require = id => id === '../../database/prisma.service' ? { PrismaService: class {} }
    : id === '../../env' ? { env } : require(id)
  mod._compile(compiled, filename)
  return mod.exports
}
const { DesktopPublishService } = load('../src/modules/desktop/desktop-publish.service.ts')
const { PublishDesktopReleaseDto } = load('../src/modules/desktop/publish-desktop-release.dto.ts')
const { validate } = createRequire(new URL('../src/modules/desktop/publish-desktop-release.dto.ts', import.meta.url))('class-validator')
const signature = 'ab'.repeat(64)
const zip = { originalname: 'haolai.zip', buffer: Buffer.from('504b030400000000', 'hex') }

test('portable publication validates, installs both files before DB insert, and preserves NSIS', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phoenix-portable-api-'))
  env.desktopPublish = { directory, origin: 'https://downloads.example.com', token: 'x'.repeat(32) }
  let creates = 0
  const service = new DesktopPublishService({ desktopRelease: {
    findUnique: async () => null,
    create: async ({ data }) => {
      creates++
      const filename = data.downloadUrl.split('/').at(-1)
      assert.deepEqual(await readFile(join(directory, filename)), filename.endsWith('.zip') ? zip.buffer : exe.buffer)
      if (filename.endsWith('.zip')) assert.equal(await readFile(join(directory, `${filename}.sig`), 'utf8'), signature)
      return data
    },
  } })
  const exeBytes = Buffer.alloc(128)
  exeBytes.writeUInt16LE(0x5a4d, 0)
  exeBytes.writeUInt32LE(64, 0x3c)
  exeBytes.writeUInt32LE(0x4550, 64)
  const exe = { originalname: 'haolai-setup.exe', buffer: exeBytes }
  try {
    for (const invalid of [undefined, '', 'a'.repeat(127), 'A'.repeat(128), `${signature}\n`]) {
      await assert.rejects(service.publish('1.0.0', '', zip, invalid), { status: 400 })
    }
    await assert.rejects(service.publish('1.0.0', '', { ...zip, buffer: exeBytes }, signature), { status: 400 })
    assert.equal(creates, 0)
    assert.deepEqual(await readdir(directory), [])
    const release = await service.publish('1.0.0', 'portable', zip, signature)
    assert.equal(release.downloadUrl, 'https://downloads.example.com/desktop-downloads/phoenix-1.0.0-portable.zip')
    await assert.rejects(service.publish('1.0.0', '', zip, 'cd'.repeat(64)), { status: 409 })
    assert.equal(await readFile(join(directory, 'phoenix-1.0.0-portable.zip.sig'), 'utf8'), signature)
    const legacy = await service.publish('1.0.1', '', exe)
    assert.equal(legacy.downloadUrl, 'https://downloads.example.com/desktop-downloads/phoenix-1.0.1-setup.exe')
    await writeFile(join(directory, 'phoenix-1.0.2-portable.zip'), 'existing')
    await assert.rejects(service.publish('1.0.2', '', zip, signature), { status: 409 })
    assert.equal(await readFile(join(directory, 'phoenix-1.0.2-portable.zip'), 'utf8'), 'existing')
    assert.equal(creates, 2)
    const failing = new DesktopPublishService({ desktopRelease: {
      findUnique: async () => null, create: async () => { throw new Error('DB unavailable') },
    } })
    await assert.rejects(failing.publish('1.0.3', '', zip, signature), /DB unavailable/)
    assert.equal(await readFile(join(directory, 'phoenix-1.0.3-portable.zip.sig'), 'utf8'), signature)
    assert.deepEqual(await readFile(join(directory, 'phoenix-1.0.3-portable.zip')), zip.buffer)
    assert.equal((await readdir(directory)).some(name => name.startsWith('.upload-')), false)
    for (const value of [signature, 'A'.repeat(128), `${signature}\n`]) {
      const errors = await validate(Object.assign(new PublishDesktopReleaseDto(), { version: '1.0.0', signature: value }))
      assert.equal(errors.length, value === signature ? 0 : 1)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
