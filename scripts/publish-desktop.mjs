import { readFile } from 'node:fs/promises'
import { createPrivateKey, sign } from 'node:crypto'
import path from 'node:path'

const args = process.argv.slice(2)
const [version, zipPath, ...noteParts] = args[0] === '--' ? args.slice(1) : args
const notes = noteParts.join(' ')
const endpoint = process.env.PHOENIX_DESKTOP_PUBLISH_URL
const token = process.env.DESKTOP_PUBLISH_TOKEN
const privateKeyPath = process.env.PHOENIX_PORTABLE_UPDATE_PRIVATE_KEY_PATH

if (!version || !zipPath || noteParts.length > 1) {
  throw new Error('用法：pnpm publish:desktop -- <version> <zip> [notes]')
}
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/.test(version)) {
  throw new Error('version 必须是有效 SemVer')
}
if (!endpoint || !token) {
  throw new Error('需设置 PHOENIX_DESKTOP_PUBLISH_URL、DESKTOP_PUBLISH_TOKEN')
}
const artifactExtension = path.extname(zipPath).toLowerCase()
if (artifactExtension === '.zip' && !privateKeyPath) {
  throw new Error('发布 portable ZIP 还需设置 PHOENIX_PORTABLE_UPDATE_PRIVATE_KEY_PATH')
}
const url = new URL(endpoint)
if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
  throw new Error('PHOENIX_DESKTOP_PUBLISH_URL 必须是无凭据、无片段的完整 HTTPS URL')
}

const artifactPath = path.resolve(zipPath)
const artifact = await readFile(artifactPath)
const extension = path.extname(artifactPath).toLowerCase()
const isPortable = extension === '.zip'
const isInstaller = extension === '.exe'
if ((!isPortable && !isInstaller) || artifact.length === 0 || artifact.length > 16 * 1024 * 1024) {
  throw new Error('发布文件必须是非空且不超过 16 MiB 的 .zip 或 .exe')
}
const privateKey = isPortable
  ? createPrivateKey(await readFile(privateKeyPath))
  : null
if (privateKey && privateKey.asymmetricKeyType !== 'ed25519') throw new Error('签名私钥必须是 Ed25519 PEM')
const signature = privateKey
  ? sign(null, Buffer.concat([Buffer.from(`phoenix-portable-v1\\n${version}\\n`, 'utf8'), artifact]), privateKey).toString('hex')
  : null

const form = new FormData()
form.set('installer', new Blob([artifact], { type: isPortable ? 'application/zip' : 'application/vnd.microsoft.portable-executable' }), isPortable ? path.basename(artifactPath) : `phoenix-${version}-setup.exe`)
if (signature) form.set('signature', signature)
form.set('version', version)
if (notes) form.set('notes', notes)

const response = await fetch(url, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}` },
  body: form,
  redirect: 'error',
  signal: AbortSignal.timeout(30_000),
})
const responseText = (await response.text()).slice(0, 2000)
if (!response.ok) throw new Error(`发布失败（HTTP ${response.status}）：${responseText}`)
console.log(responseText || `已发布 ${version}`)
