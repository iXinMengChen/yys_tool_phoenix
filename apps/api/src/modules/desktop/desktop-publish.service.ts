import { createHash, timingSafeEqual } from 'node:crypto'
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BadRequestException, ConflictException, type CanActivate, type ExecutionContext,
  Injectable, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common'
import type { Request } from 'express'
import { PrismaService } from '../../database/prisma.service'
import { env } from '../../env'

export const installerMaxBytes = 16 * 1024 * 1024

@Injectable()
export class DesktopPublishGuard implements CanActivate {
  canActivate(context: ExecutionContext): true {
    if (!env.desktopPublish) throw new ServiceUnavailableException('桌面发布未配置')
    const header = context.switchToHttp().getRequest<Request>().headers.authorization ?? ''
    const digest = (value: string) => createHash('sha256').update(value).digest()
    if (!timingSafeEqual(digest(header), digest(`Bearer ${env.desktopPublish.token}`))) {
      throw new UnauthorizedException('发布令牌无效')
    }
    return true
  }
}

function hasWindowsExecutableHeader(bytes: Buffer): boolean {
  if (bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d) return false
  const peOffset = bytes.readUInt32LE(0x3c)
  return peOffset >= 64 && peOffset <= bytes.length - 24 && bytes.readUInt32LE(peOffset) === 0x4550
}

@Injectable()
export class DesktopPublishService {
  constructor(private readonly prisma: PrismaService) {}

  async publish(version: string, notes: string, installer?: { originalname: string; buffer: Buffer }, signature?: string) {
    const config = env.desktopPublish
    if (!config) throw new ServiceUnavailableException('桌面发布未配置')
    const isPortable = installer && /\.zip$/i.test(installer.originalname)
    if (!installer || (isPortable
      ? installer.buffer.length < 4 || installer.buffer.readUInt32LE(0) !== 0x04034b50
      : !/-setup\.exe$/i.test(installer.originalname) || !hasWindowsExecutableHeader(installer.buffer))) {
      throw new BadRequestException('请上传 Windows -setup.exe 安装包或 portable ZIP 包')
    }
    if (isPortable && (typeof signature !== 'string' || !/^[0-9a-f]{128}(?![\s\S])/.test(signature))) {
      throw new BadRequestException('portable ZIP 需要 128 位小写十六进制 Ed25519 签名')
    }
    const table = this.prisma.desktopRelease
    if (await table.findUnique({ where: { version }, select: { version: true } })) {
      throw new ConflictException('该版本已发布，不允许覆盖')
    }

    const filename = `phoenix-${version}-${isPortable ? 'portable.zip' : 'setup.exe'}`
    await mkdir(config.directory, { recursive: true })
    const stagingDir = await mkdtemp(join(config.directory, '.upload-'))
    try {
      const staged = join(stagingDir, 'installer')
      await writeFile(staged, installer.buffer, { mode: 0o644 })
      // Same filesystem; links publish complete bytes and never replace existing targets.
      // Publish the signature first so a newly visible ZIP always has its sidecar.
      if (isPortable && signature !== undefined) {
        const stagedSignature = join(stagingDir, 'signature')
        await writeFile(stagedSignature, signature, { mode: 0o644 })
        await link(stagedSignature, join(config.directory, `${filename}.sig`))
      }
      await link(staged, join(config.directory, filename))
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        throw new ConflictException('该版本的发布文件已存在，不允许覆盖')
      }
      throw error
    } finally {
      await rm(stagingDir, { recursive: true, force: true })
    }

    // Keep the file on DB failure: a failed response cannot prove the commit did not happen.
    return table.create({
      data: { version, notes, downloadUrl: `${config.origin}/desktop-downloads/${filename}` },
      select: { version: true, notes: true, downloadUrl: true },
    })
  }
}
