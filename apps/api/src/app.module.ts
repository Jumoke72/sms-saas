import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { json, type NextFunction, type Request, type Response } from 'express';
import { requestContext } from './common/context.js';
import { RequestGuard } from './common/request.guard.js';
import { config } from './config.js';
import { Db } from './db/database.js';
import { AcademicsModule } from './modules/academics/academics.module.js';
import { AssignmentsModule } from './modules/addons/assignments.module.js';
import { HostelModule } from './modules/addons/hostel.module.js';
import { LibraryModule } from './modules/addons/library.module.js';
import { TransportModule } from './modules/addons/transport.module.js';
import { AttendanceModule } from './modules/attendance/attendance.module.js';
import { AuditModule } from './modules/audit/audit.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { ExamsModule } from './modules/exams/exams.module.js';
import { FinanceModule } from './modules/finance/finance.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { PayrollModule } from './modules/payroll/payroll.module.js';
import { DocumentsModule } from './modules/students/documents.module.js';
import { TimetableModule } from './modules/academics/timetable.module.js';
import { SchoolsModule } from './modules/schools/schools.module.js';
import { StaffModule } from './modules/staff/staff.module.js';
import { StudentsModule } from './modules/students/students.module.js';
import { TenancyModule } from './modules/tenancy/signup.module.js';
import { UsersModule } from './modules/users/users.module.js';

@Global()
@Module({ providers: [Db], exports: [Db] })
export class DbModule {}

/**
 * One deployable, one Nest module per domain module. Modules talk to each other through exported services,
 * never by reading each other's tables. RequestGuard is global, so a new route is protected unless it opts out.
 */
@Module({
  imports: [DbModule, AuditModule, AuthModule, TenancyModule, SchoolsModule, UsersModule, AcademicsModule, StudentsModule, StaffModule, AttendanceModule, TimetableModule, DocumentsModule, ExamsModule, NotificationsModule, FinanceModule, PayrollModule, LibraryModule, TransportModule, HostelModule, AssignmentsModule],
  providers: [{ provide: APP_GUARD, useClass: RequestGuard }],
})
export class AppModule {}

/** Shared by the server and the tests so both run the same middleware. */
export function configureApp(app: INestApplication): void {
  app.use(
    json({
      limit: '10mb', // spreadsheet imports and document uploads arrive as JSON
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf; // webhook signatures are checked against the raw bytes
      },
    }),
  );
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    requestContext.run({}, next);
  });
  app.enableCors({
    origin: config.webOrigin.split(',').map((o) => o.trim()),
    allowedHeaders: ['content-type', 'authorization', 'x-tenant-slug'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  app.enableShutdownHooks();
}
