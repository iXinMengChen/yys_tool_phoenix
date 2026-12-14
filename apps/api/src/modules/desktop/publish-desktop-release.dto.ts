import { IsOptional, IsString, Matches, MaxLength } from 'class-validator'

export class PublishDesktopReleaseDto {
  @IsString()
  @Matches(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/)
  version!: string

  @IsOptional()
  @IsString()
  @MaxLength(16000)
  notes = ''

  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f]{128}(?![\s\S])/)
  signature?: string
}
