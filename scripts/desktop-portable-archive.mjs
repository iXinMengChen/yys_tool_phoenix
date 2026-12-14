import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export async function createPortableArchive(sourceDirectory, archivePath) {
  const markerPath = path.join(sourceDirectory, '.phoenix-portable')
  await writeFile(markerPath, 'phoenix-portable-v1\n')
  await mkdir(path.dirname(archivePath), { recursive: true })
  const result = spawnSync('tar.exe', [
    '-a', '-c', '-f', archivePath, '-C', sourceDirectory,
    '号来 Phoenix.exe', '.phoenix-portable', 'static-data',
  ], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`tar.exe ZIP 创建失败：${result.status}`)
}
