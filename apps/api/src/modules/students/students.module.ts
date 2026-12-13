import { Body, Controller, Get, HttpCode, Inject, Module, Param, Patch, Post, Query } from '@nestjs/common';
import {
  STUDENT_STATUSES,
  admitStudentSchema,
  guardianInputSchema,
  importStudentsSchema,
  moveStudentSchema,
  updateStudentSchema,
  withdrawStudentSchema,
  type StudentStatus,
} from '@sms/shared';
import { parseBody, parseId } from '../../common/http.js';
import { StudentsService } from './students.service.js';

@Controller()
export class StudentsController {
  constructor(@Inject(StudentsService) private readonly students: StudentsService) {}

  @Get('schools/:schoolId/students')
  list(@Param('schoolId') schoolId: string, @Query('q') q?: string, @Query('classId') classId?: string, @Query('status') status?: string, @Query('page') page?: string) {
    return this.students.list(parseId(schoolId), {
      q: q?.trim().slice(0, 80) || undefined,
      classId: classId ? parseId(classId) : undefined,
      status: STUDENT_STATUSES.includes(status as StudentStatus) ? (status as StudentStatus) : undefined,
      page: Math.max(1, Math.floor(Number(page)) || 1),
    });
  }

  @Post('schools/:schoolId/students')
  admit(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.students.admit(parseId(schoolId), parseBody(admitStudentSchema, body));
  }

  @Post('schools/:schoolId/students/import')
  @HttpCode(200)
  importCsv(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.students.importCsv(parseId(schoolId), parseBody(importStudentsSchema, body));
  }

  @Get('students/:id')
  profile(@Param('id') id: string) {
    return this.students.profile(parseId(id));
  }

  @Patch('students/:id')
  update(@Param('id') id: string, @Body() body: unknown) {
    return this.students.update(parseId(id), parseBody(updateStudentSchema, body));
  }

  @Post('students/:id/guardians')
  addGuardian(@Param('id') id: string, @Body() body: unknown) {
    return this.students.addGuardian(parseId(id), parseBody(guardianInputSchema, body));
  }

  @Post('students/:id/move')
  @HttpCode(200)
  move(@Param('id') id: string, @Body() body: unknown) {
    return this.students.move(parseId(id), parseBody(moveStudentSchema, body).classId);
  }

  @Post('students/:id/withdraw')
  @HttpCode(200)
  withdraw(@Param('id') id: string, @Body() body: unknown) {
    const input = parseBody(withdrawStudentSchema, body);
    return this.students.withdraw(parseId(id), input.outcome, input.on);
  }
}

@Module({ controllers: [StudentsController], providers: [StudentsService] })
export class StudentsModule {}
