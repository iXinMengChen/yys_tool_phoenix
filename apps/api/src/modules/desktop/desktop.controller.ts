import { Body, Controller, Get, Header, HttpStatus, MaxFileSizeValidator, ParseFilePipe, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { DesktopReleaseInfo } from '@phoenix/types'
import { PrismaService } from '../../database/prisma.service'
import { DesktopPublishGuard, DesktopPublishService, installerMaxBytes } from './desktop-publish.service'
import { PublishDesktopReleaseDto } from './publish-desktop-release.dto'

@ApiTags('桌面应用')
@Controller('desktop')
export class DesktopController {
  constructor(private readonly prisma: PrismaService, private readonly publisher: DesktopPublishService) {}

  @Get('version')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: '查询桌面应用发布版本与下载地址（不自动安装）' })
  @ApiOkResponse({
    description: '无发布记录返回 configured:false；有记录返回版本、HTTPS 下载地址和发布说明',
    schema: {
      type: 'object', required: ['code', 'message', 'data'],
      properties: {
        code: { type: 'integer', enum: [HttpStatus.OK] },
        message: { type: 'string', enum: ['success'] },
        data: {
          oneOf: [
            { type: 'object', required: ['configured'], properties: { configured: { type: 'boolean', enum: [false] } } },
            { type: 'object', required: ['configured', 'version', 'downloadUrl', 'notes'], properties: {
              configured: { type: 'boolean', enum: [true] }, version: { type: 'string', description: 'SemVer 2.0 版本' },
              downloadUrl: { type: 'string', format: 'uri', description: 'HTTPS 下载地址' }, notes: { type: 'string', description: '纯文本发布说明，可为空' },
            } },
          ],
        },
      },
    },
  })
  async getVersion(): Promise<DesktopReleaseInfo> {
    const release = await this.prisma.desktopRelease.findFirst({
      orderBy: [{ publishedAt: 'desc' }, { version: 'asc' }],
      select: { version: true, downloadUrl: true, notes: true },
    })
    if (!release) return { configured: false }
    return { configured: true, ...release }
  }

  @Post('releases')
  @UseGuards(DesktopPublishGuard)
  @UseInterceptors(FileInterceptor('installer', { limits: { fileSize: installerMaxBytes, files: 1 } }))
  @ApiOperation({ summary: '上传并发布桌面安装包（需要服务端发布令牌）' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['version', 'installer'], properties: {
    version: { type: 'string', example: '1.0.0-beta.11' },
    notes: { type: 'string', maxLength: 16000 },
    installer: { type: 'string', format: 'binary', description: 'Windows -setup.exe 或 portable .zip，最多 16 MiB' },
    signature: { type: 'string', pattern: '^[0-9a-f]{128}$', description: 'ZIP 必填：对 ZIP 原始字节的 Ed25519 签名，128 位小写十六进制' },
  } } })
  async publish(
    @Body() body: PublishDesktopReleaseDto,
    @UploadedFile(new ParseFilePipe({ validators: [
      new MaxFileSizeValidator({ maxSize: installerMaxBytes }),
    ] })) installer: { originalname: string; buffer: Buffer },
  ) {
    return this.publisher.publish(body.version, body.notes ?? '', installer, body.signature)
  }
}
