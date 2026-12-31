import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { demoSampleArchiveRequestSchema } from '@verune/contracts';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { Public } from '../../../platform/security/public.decorator';
import { DemoService } from '../application/demo.service';

@Controller('api/v1/demo')
export class DemoController {
  constructor(private readonly demo: DemoService) {}

  @Public()
  @Get('config')
  getConfig(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=600');
    return this.demo.getConfig();
  }

  @Public()
  @Post('sandbox')
  @HttpCode(201)
  async createSandbox(@Req() req: Request) {
    return this.demo.createSandboxOrganization(req.ip ?? 'unknown');
  }

  @Public()
  @Get('samples')
  async listSamples(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=600');
    const samples = await this.demo.listSamples();
    return { samples };
  }

  @Public()
  @Get('samples/:sampleId/download')
  async downloadSample(@Param('sampleId') sampleId: string, @Res() res: Response) {
    const file = await this.demo.downloadSample(sampleId);
    const safeName = file.filename.replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.content);
  }

  @Public()
  @Post('samples/download-zip')
  @HttpCode(200)
  async downloadSamplesZip(@Req() req: Request, @Res() res: Response) {
    const parsed = demoSampleArchiveRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: 'Danh sách tài liệu mẫu không hợp lệ (chọn 1–30 mẫu).',
      });
    }
    const archive = await this.demo.downloadSamplesZip(parsed.data.sampleIds, req.ip ?? 'unknown');
    const safeName = archive.filename.replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(archive.content);
  }

  @Public()
  @Post('samples/:sampleId/evaluate')
  @HttpCode(200)
  async evaluateSample(@Param('sampleId') sampleId: string, @Req() req: Request) {
    const forceVlm =
      req.query?.forceVlm === 'true' ||
      (req.body as { forceVlm?: unknown } | undefined)?.forceVlm === true ||
      (req.body as { forceVlm?: unknown } | undefined)?.forceVlm === 'true';
    return this.demo.evaluateSample(sampleId, req.ip ?? 'unknown', { forceVlm });
  }

  @Public()
  @Post('evaluate-upload')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 25 * 1024 * 1024, files: 1 },
    }),
  )
  async evaluateUpload(@Req() req: Request, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException();
    const forceVlm =
      req.query?.forceVlm === 'true' ||
      (req.body as { forceVlm?: unknown } | undefined)?.forceVlm === true ||
      (req.body as { forceVlm?: unknown } | undefined)?.forceVlm === 'true';
    return this.demo.evaluateUpload(file, req.ip ?? 'unknown', { forceVlm });
  }
}
