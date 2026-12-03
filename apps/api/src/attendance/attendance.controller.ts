import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { AuthenticatedRequest, JwtAuthGuard } from '../auth/auth.guards';
import { APP_CONFIG, AppConfig } from '../common/config';
import { getRequestId, okEnvelope } from '../common/envelope';
import { AttendanceService } from './attendance.service';

@Controller('api/v1/attendance')
@UseGuards(JwtAuthGuard)
export class AttendanceController {
  constructor(
    private readonly attendanceService: AttendanceService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('current')
  async current(@Req() req: AuthenticatedRequest) {
    const data = await this.attendanceService.getCurrentAttendance(req.user!.sub);
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Get('history')
  async history(
    @Req() req: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
  ) {
    const data = await this.attendanceService.getHistory(req.user!.sub, {
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
      status,
    });
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Post('check-in')
  async checkIn(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body()
    body: {
      qr_payload?: string;
      latitude?: number | null;
      longitude?: number | null;
      accuracy_meters?: number | null;
    },
  ) {
    const result = await this.attendanceService.checkIn({
      userId: req.user!.sub,
      userRole: req.user!.role,
      idempotencyKey,
      requestId: getRequestId(req),
      body: body ?? {},
    });
    res
      .status(result.statusCode)
      .json(okEnvelope(result.data, req, this.config.instanceId));
  }

  @Post(':attendance_id/check-out')
  async checkOut(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Param('attendance_id') attendanceId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body()
    body: {
      qr_payload?: string;
      latitude?: number | null;
      longitude?: number | null;
      accuracy_meters?: number | null;
    },
  ) {
    const result = await this.attendanceService.checkOut({
      userId: req.user!.sub,
      userRole: req.user!.role,
      attendanceId,
      idempotencyKey,
      requestId: getRequestId(req),
      body: body ?? {},
    });
    res
      .status(result.statusCode)
      .json(okEnvelope(result.data, req, this.config.instanceId));
  }
}
