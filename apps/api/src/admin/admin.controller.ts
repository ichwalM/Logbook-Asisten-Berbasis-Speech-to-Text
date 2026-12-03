import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { AuthenticatedRequest, JwtAuthGuard, Roles, RolesGuard } from '../auth/auth.guards';
import { APP_CONFIG, AppConfig } from '../common/config';
import { getRequestId, okEnvelope } from '../common/envelope';
import { LogbooksService } from '../logbooks/logbooks.service';
import { AdminService } from './admin.service';

@Controller('api/v1/admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly logbooksService: LogbooksService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('summary')
  async summary(@Req() req: AuthenticatedRequest, @Query('date') date?: string) {
    const data = await this.adminService.getSummary(date);
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Get('attendance')
  async listAttendance(
    @Req() req: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('lab_id') labId?: string,
    @Query('lab_code') labCode?: string,
    @Query('status') status?: string,
    @Query('date') date?: string,
  ) {
    const data = await this.adminService.listAttendance({
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
      search,
      lab_id: labId,
      lab_code: labCode,
      status,
      date,
    });
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Get('attendance/:attendance_id')
  async attendanceDetail(
    @Req() req: AuthenticatedRequest,
    @Param('attendance_id') attendanceId: string,
  ) {
    const data = await this.adminService.getAttendanceDetail(attendanceId);
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Post('attendance/:attendance_id/void')
  @HttpCode(HttpStatus.OK)
  async voidAttendance(
    @Req() req: AuthenticatedRequest,
    @Param('attendance_id') attendanceId: string,
    @Body() body: { reason?: string },
  ) {
    const data = await this.adminService.voidAttendance(
      attendanceId,
      body?.reason ?? '',
      req.user!.sub,
      getRequestId(req),
    );
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Get('logbooks')
  async listLogbooks(
    @Req() req: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('lab_id') labId?: string,
    @Query('lab_code') labCode?: string,
    @Query('status') status?: string,
    @Query('source') source?: string,
  ) {
    const data = await this.adminService.listLogbooks({
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
      search,
      lab_id: labId,
      lab_code: labCode,
      status,
      source,
    });
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Get('logbooks/:logbook_id')
  async logbookDetail(
    @Req() req: AuthenticatedRequest,
    @Param('logbook_id') logbookId: string,
  ) {
    const data = await this.adminService.getAdminLogbook(logbookId);
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Get('logbooks/:logbook_id/audio')
  async streamAdminAudio(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Param('logbook_id') logbookId: string,
  ) {
    const audio = await this.logbooksService.getPrivateAudio(
      logbookId,
      req.user!.sub,
      'ADMIN',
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

  @Get('users')
  async listUsers(
    @Req() req: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('role') role?: string,
    @Query('status') status?: string,
  ) {
    const data = await this.adminService.listUsers({
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 50,
      search,
      role,
      status,
    });
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Post('users')
  @HttpCode(HttpStatus.CREATED)
  async createUser(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: {
      nim?: string;
      email?: string;
      full_name?: string;
      password?: string;
      role?: string;
    },
  ) {
    const data = await this.adminService.createUser(body ?? {}, req.user!.sub, getRequestId(req));
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Patch('users/:user_id')
  async updateUser(
    @Req() req: AuthenticatedRequest,
    @Param('user_id') userId: string,
    @Body()
    body: {
      nim?: string;
      email?: string;
      full_name?: string;
      role?: string;
      status?: string;
      password?: string;
    },
  ) {
    const data = await this.adminService.updateUser(
      userId,
      body ?? {},
      req.user!.sub,
      getRequestId(req),
    );
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Get('laboratories')
  async listLaboratories(
    @Req() req: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
  ) {
    const data = await this.adminService.listLaboratories({
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 50,
      status,
    });
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Post('laboratories')
  @HttpCode(HttpStatus.CREATED)
  async createLaboratory(
    @Req() req: AuthenticatedRequest,
    @Body() body: { lab_code?: string; name?: string; room?: string },
  ) {
    const data = await this.adminService.createLaboratory(
      body ?? {},
      req.user!.sub,
      getRequestId(req),
    );
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Patch('laboratories/:lab_id')
  async updateLaboratory(
    @Req() req: AuthenticatedRequest,
    @Param('lab_id') labId: string,
    @Body() body: { name?: string; room?: string; status?: string },
  ) {
    const data = await this.adminService.updateLaboratory(
      labId,
      body ?? {},
      req.user!.sub,
      getRequestId(req),
    );
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Post('laboratories/:lab_id/rotate-qr')
  @HttpCode(HttpStatus.OK)
  async rotateQr(@Req() req: AuthenticatedRequest, @Param('lab_id') labId: string) {
    const data = await this.adminService.rotateLabQr(labId, req.user!.sub, getRequestId(req));
    return okEnvelope(data, req, this.config.instanceId);
  }
}
