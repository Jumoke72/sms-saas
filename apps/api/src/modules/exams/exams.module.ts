import { Body, Controller, Get, HttpCode, Inject, Module, Param, Post, Put, Query } from '@nestjs/common';
import { examSchema, scoresSchema } from '@sms/shared';
import { parseBody, parseId } from '../../common/http.js';
import { ExamsService } from './exams.service.js';

@Controller()
export class ExamsController {
  constructor(@Inject(ExamsService) private readonly exams: ExamsService) {}

  @Get('schools/:schoolId/exams')
  list(@Param('schoolId') schoolId: string) {
    return this.exams.list(parseId(schoolId));
  }

  @Post('schools/:schoolId/exams')
  create(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.exams.create(parseId(schoolId), parseBody(examSchema, body));
  }

  @Get('exams/:id')
  detail(@Param('id') id: string) {
    return this.exams.detail(parseId(id));
  }

  @Get('exams/:id/scores')
  scores(@Param('id') id: string, @Query('classId') classId: string, @Query('subjectId') subjectId: string) {
    return this.exams.scores(parseId(id), parseId(classId ?? ''), parseId(subjectId ?? ''));
  }

  @Put('exams/:id/scores')
  saveScores(@Param('id') id: string, @Body() body: unknown) {
    return this.exams.saveScores(parseId(id), parseBody(scoresSchema, body));
  }

  @Post('exams/:id/compute')
  @HttpCode(200)
  compute(@Param('id') id: string) {
    return this.exams.compute(parseId(id));
  }

  @Post('exams/:id/publish')
  @HttpCode(200)
  publish(@Param('id') id: string) {
    return this.exams.publish(parseId(id));
  }

  @Post('exams/:id/reopen')
  @HttpCode(200)
  reopen(@Param('id') id: string) {
    return this.exams.reopen(parseId(id));
  }

  @Get('students/:studentId/results')
  studentResults(@Param('studentId') studentId: string) {
    return this.exams.studentResults(parseId(studentId));
  }

  @Get('my/children/:studentId/results')
  childResults(@Param('studentId') studentId: string) {
    return this.exams.childResults(parseId(studentId));
  }
}

@Module({ controllers: [ExamsController], providers: [ExamsService], exports: [ExamsService] })
export class ExamsModule {}
