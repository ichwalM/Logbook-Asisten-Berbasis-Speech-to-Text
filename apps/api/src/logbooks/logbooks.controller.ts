import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { memoryStorage } from 'multer';
import { AuthenticatedRequest, JwtAuthGuard } from '../auth/auth.guards';
import { APP_CONFIG, AppConfig } from '../common/config';
import { getRequestId, okEnvelope } from '../common/envelope';
import { LogbooksService } from './logbooks.service';

@Controller('api/v1/logbooks')
@UseGuards(JwtAuthGuard)
export class LogbooksController {
  constructor(
    private readonly logbooksService: LogbooksService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post(':logbook_id/audio')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: {
        fileSize: Number(process.env.MAX_AUDIO_SIZE_BYTES || 15 * 1024 * 1024),
      },
    }),
  )
  async uploadAudio(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Param('logbook_id') logbookId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body('duration_seconds') durationSeconds?: string,
  ) {
    const result = await this.logbooksService.uploadAudio({
      logbookId,
      actorId: req.user!.sub,
      actorRole: req.user!.role,
      idempotencyKey,
      requestId: getRequestId(req),
      file,
      durationSeconds,
    });
    res
      .status(result.statusCode)
      .json(okEnvelope(result.data, req, this.config.instanceId));
  }

  @Get(':logbook_id')
  async getLogbook(
    @Req() req: AuthenticatedRequest,
    @Param('logbook_id') logbookId: string,
  ) {
    const data = await this.logbooksService.getLogbook(
      logbookId,
      req.user!.sub,
      req.user!.role,
    );
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Post(':logbook_id/retry')
  async retryAi(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Param('logbook_id') logbookId: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const result = await this.logbooksService.retryAiProcessing({
      logbookId,
      actorId: req.user!.sub,
      actorRole: req.user!.role,
      idempotencyKey,
      requestId: getRequestId(req),
    });
    res
      .status(result.statusCode)
      .json(okEnvelope(result.data, req, this.config.instanceId));
  }

  @Post(':logbook_id/manual-fallback')
  async manualFallback(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Param('logbook_id') logbookId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: { final_text?: string; reason?: string },
  ) {
    const result = await this.logbooksService.submitManualFallback({
      logbookId,
      actorId: req.user!.sub,
      actorRole: req.user!.role,
      idempotencyKey,
      requestId: getRequestId(req),
      body: body ?? {},
    });
    res
      .status(result.statusCode)
      .json(okEnvelope(result.data, req, this.config.instanceId));
  }

  @Post(':logbook_id/confirm')
  async confirm(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Param('logbook_id') logbookId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: { final_text?: string; acknowledged?: boolean },
  ) {
    const result = await this.logbooksService.confirmLogbook({
      logbookId,
      actorId: req.user!.sub,
      actorRole: req.user!.role,
      idempotencyKey,
      requestId: getRequestId(req),
      body: body ?? {},
    });
    res
      .status(result.statusCode)
      .json(okEnvelope(result.data, req, this.config.instanceId));
  }

  @Get(':logbook_id/audio-access')
  async streamAudio(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Param('logbook_id') logbookId: string,
  ) {
    const audio = await this.logbooksService.getPrivateAudio(
      logbookId,
      req.user!.sub,
      req.user!.role,
    );
    res.setHeader('Content-Type', audio.contentType);
    res.setHeader('Content-Length', String(audio.buffer.length));
    res.setHeader('Content-Disposition', `inline; filename="${audio.filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Audio-Source-Node', audio.sourceNode);
    res.setHeader('X-Instance-Id', this.config.instanceId);
    if (audio.sha256) {
      res.setHeader('X-Audio-Sha256', audio.sha256);
    }
    res.status(200).send(audio.buffer);
  }
}
