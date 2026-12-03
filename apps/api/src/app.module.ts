import { Module } from '@nestjs/common';
import { AdminController } from './admin/admin.controller';
import { AdminService } from './admin/admin.service';
import { AttendanceController } from './attendance/attendance.controller';
import { AttendanceService } from './attendance/attendance.service';
import { AuthController } from './auth/auth.controller';
import { JwtAuthGuard, RolesGuard } from './auth/auth.guards';
import { AuthService } from './auth/auth.service';
import { TokenService } from './auth/token.service';
import { AuditService } from './common/audit.service';
import { APP_CONFIG, AppConfig, loadConfig } from './common/config';
import { IdempotencyService } from './common/idempotency.service';
import { DatabaseService } from './db/database.service';
import { HealthController } from './health/health.controller';
import { LogbooksController } from './logbooks/logbooks.controller';
import { LogbooksService } from './logbooks/logbooks.service';
import { MinioStorageService } from './storage/minio.service';

@Module({
  controllers: [
    HealthController,
    AuthController,
    AttendanceController,
    LogbooksController,
    AdminController,
  ],
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: () => loadConfig(),
    },
    {
      provide: DatabaseService,
      useFactory: (cfg: AppConfig) => new DatabaseService(cfg),
      inject: [APP_CONFIG],
    },
    {
      provide: MinioStorageService,
      useFactory: (cfg: AppConfig) => new MinioStorageService(cfg),
      inject: [APP_CONFIG],
    },
    {
      provide: TokenService,
      useFactory: (cfg: AppConfig) => new TokenService(cfg),
      inject: [APP_CONFIG],
    },
    AuditService,
    IdempotencyService,
    JwtAuthGuard,
    RolesGuard,
    {
      provide: AuthService,
      useFactory: (
        db: DatabaseService,
        tokens: TokenService,
        audit: AuditService,
        cfg: AppConfig,
      ) => new AuthService(db, tokens, audit, cfg),
      inject: [DatabaseService, TokenService, AuditService, APP_CONFIG],
    },
    {
      provide: AttendanceService,
      useFactory: (
        db: DatabaseService,
        idem: IdempotencyService,
        audit: AuditService,
        cfg: AppConfig,
      ) => new AttendanceService(db, idem, audit, cfg),
      inject: [DatabaseService, IdempotencyService, AuditService, APP_CONFIG],
    },
    {
      provide: LogbooksService,
      useFactory: (
        db: DatabaseService,
        minio: MinioStorageService,
        idem: IdempotencyService,
        audit: AuditService,
        cfg: AppConfig,
      ) => new LogbooksService(db, minio, idem, audit, cfg),
      inject: [DatabaseService, MinioStorageService, IdempotencyService, AuditService, APP_CONFIG],
    },
    {
      provide: AdminService,
      useFactory: (
        db: DatabaseService,
        tokens: TokenService,
        audit: AuditService,
        minio: MinioStorageService,
        cfg: AppConfig,
      ) => new AdminService(db, tokens, audit, minio, cfg),
      inject: [DatabaseService, TokenService, AuditService, MinioStorageService, APP_CONFIG],
    },
  ],
})
export class AppModule {}
