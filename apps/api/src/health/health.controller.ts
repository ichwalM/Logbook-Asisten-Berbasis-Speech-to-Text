import { Controller, Get, HttpStatus, Inject, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { APP_CONFIG, AppConfig } from '../common/config';
import { AppError, okEnvelope } from '../common/envelope';
import { DatabaseService } from '../db/database.service';
import { MinioStorageService } from '../storage/minio.service';

@Controller()
export class HealthController {
  private readonly startedAt = Date.now();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: DatabaseService,
    private readonly minio: MinioStorageService,
  ) {}

  @Get('health/live')
  live(@Req() req: Request, @Res() res: Response): void {
    res.setHeader('X-Instance-Id', this.config.instanceId);
    res.status(HttpStatus.OK).json(
      okEnvelope(
        {
          status: 'ok',
          service: 'api',
          instance_id: this.config.instanceId,
          db: 'ok',
          uptime_seconds: Math.floor((Date.now() - this.startedAt) / 1000),
          timestamp: new Date().toISOString(),
        },
        req,
        this.config.instanceId,
      ),
    );
  }

  @Get(['health', 'health/ready', 'api/v1/health'])
  async health(@Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader('X-Instance-Id', this.config.instanceId);
    const dbStatus = await this.db.healthCheck();
    if (!dbStatus.ok) {
      throw new AppError({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: 'DB_UNAVAILABLE',
        message: 'Koneksi MySQL tidak tersedia.',
        retryable: true,
        details: {
          instance_id: this.config.instanceId,
          db: 'error',
        },
      });
    }

    const minioStatus = await this.minio.checkHealthSummary();
    const overallStatus =
      minioStatus.primary === 'ok' && minioStatus.secondary === 'ok' ? 'ok' : 'degraded';

    res.status(HttpStatus.OK).json(
      okEnvelope(
        {
          status: overallStatus,
          service: 'api',
          instance_id: this.config.instanceId,
          db: 'ok',
          minio: minioStatus,
          uptime_seconds: Math.floor((Date.now() - this.startedAt) / 1000),
          timestamp: new Date().toISOString(),
        },
        req,
        this.config.instanceId,
      ),
    );
  }
}
