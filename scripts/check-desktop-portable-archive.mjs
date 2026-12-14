import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createPortableArchive } from './desktop-portable-archive.mjs'

const tmp = await mkdtemp(path.join(os.tmpdir(), 'phoenix-portable-zip-'))
try {
  const source = path.join(tmp, 'portable')
  await mkdir(path.join(source, 'static-data', 'assets'), { recursive: true })
  await writeFile(path.join(source, '号来 Phoenix.exe'), 'fixture-exe')
  await writeFile(path.join(source, 'static-data', 'assets', 'icon.png'), 'fixture-asset')
  const archive = path.join(tmp, 'test.zip')
  await createPortableArchive(source, archive)
  assert.equal(await readFile(path.join(source, '.phoenix-portable'), 'utf8'), 'phoenix-portable-v1\n')
  const extracted = path.join(tmp, 'extracted')
  await mkdir(extracted)
  const unpack = spawnSync('tar.exe', ['-xf', archive, '-C', extracted], { encoding: 'utf8' })
  assert.equal(unpack.status, 0, unpack.stderr)
  assert.deepEqual(new Set(await readdir(extracted)), new Set(['号来 Phoenix.exe', '.phoenix-portable', 'static-data']))
  assert.equal(await readFile(path.join(extracted, '.phoenix-portable'), 'utf8'), 'phoenix-portable-v1\n')
  assert.equal(await readFile(path.join(extracted, 'static-data', 'assets', 'icon.png'), 'utf8'), 'fixture-asset')
  console.log('Portable ZIP temporary fixture passed')
} finally {
  await rm(tmp, { recursive: true, force: true })
}
