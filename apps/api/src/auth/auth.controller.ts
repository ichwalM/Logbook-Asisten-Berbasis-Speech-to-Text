import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../common/config';
import { getRequestId, okEnvelope } from '../common/envelope';
import { AuthenticatedRequest, JwtAuthGuard } from './auth.guards';
import { AuthService } from './auth.service';

@Controller('api/v1')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('auth/login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() body: { login?: string; password?: string; device_label?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.authService.login(
      {
        login: body?.login ?? '',
        password: body?.password ?? '',
        device_label: body?.device_label,
      },
      getRequestId(req),
    );
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Post('auth/refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Body() body: { refresh_token?: string }, @Req() req: AuthenticatedRequest) {
    const data = await this.authService.refresh(body?.refresh_token ?? '', getRequestId(req));
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Post('auth/logout')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async logout(@Body() body: { refresh_token?: string }, @Req() req: AuthenticatedRequest) {
    const data = await this.authService.logout(
      req.user!.sub,
      req.user!.role,
      body?.refresh_token,
      getRequestId(req),
    );
    return okEnvelope(data, req, this.config.instanceId);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@Req() req: AuthenticatedRequest) {
    const data = await this.authService.getMe(req.user!.sub);
    return okEnvelope(data, req, this.config.instanceId);
  }
}
