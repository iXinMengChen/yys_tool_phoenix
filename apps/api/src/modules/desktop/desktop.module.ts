import { Module } from '@nestjs/common'
import { DesktopController } from './desktop.controller'
import { DesktopPublishGuard, DesktopPublishService } from './desktop-publish.service'

@Module({ controllers: [DesktopController], providers: [DesktopPublishGuard, DesktopPublishService] })
export class DesktopModule {}
