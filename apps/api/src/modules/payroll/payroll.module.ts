import { Body, Controller, Get, Header, HttpCode, Inject, Module, Param, Post, Put } from '@nestjs/common';
import { adjustmentSchema, leaveSchema, payComponentsSchema, payrollRulesSchema, runSchema } from '@sms/shared';
import { parseBody, parseId } from '../../common/http.js';
import { PayrollService } from './payroll.service.js';

@Controller()
export class PayrollController {
  constructor(@Inject(PayrollService) private readonly payroll: PayrollService) {}

  /* Rules */

  @Get('schools/:schoolId/payroll/rules')
  rules(@Param('schoolId') schoolId: string) {
    return this.payroll.rules(parseId(schoolId));
  }

  @Put('schools/:schoolId/payroll/rules')
  saveRules(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.payroll.saveRules(parseId(schoolId), parseBody(payrollRulesSchema, body));
  }

  @Post('schools/:schoolId/payroll/rules/approve')
  @HttpCode(200)
  approveRules(@Param('schoolId') schoolId: string) {
    return this.payroll.approveRules(parseId(schoolId));
  }

  /* Staff pay and leave */

  @Get('schools/:schoolId/payroll/staff')
  staffPay(@Param('schoolId') schoolId: string) {
    return this.payroll.staffPay(parseId(schoolId));
  }

  @Put('schools/:schoolId/payroll/staff/:userId')
  @HttpCode(204)
  async setStaffPay(@Param('schoolId') schoolId: string, @Param('userId') userId: string, @Body() body: unknown) {
    await this.payroll.setStaffPay(parseId(schoolId), parseId(userId), parseBody(payComponentsSchema, body));
  }

  @Get('schools/:schoolId/leave')
  leave(@Param('schoolId') schoolId: string) {
    return this.payroll.leave(parseId(schoolId));
  }

  @Post('schools/:schoolId/leave')
  recordLeave(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.payroll.recordLeave(parseId(schoolId), parseBody(leaveSchema, body));
  }

  /* Runs */

  @Get('schools/:schoolId/payroll/runs')
  runs(@Param('schoolId') schoolId: string) {
    return this.payroll.runs(parseId(schoolId));
  }

  @Post('schools/:schoolId/payroll/runs')
  createRun(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.payroll.createRun(parseId(schoolId), parseBody(runSchema, body).month);
  }

  @Get('payroll/runs/:id')
  run(@Param('id') id: string) {
    return this.payroll.run(parseId(id));
  }

  @Post('payroll/runs/:id/compute')
  @HttpCode(200)
  compute(@Param('id') id: string) {
    return this.payroll.compute(parseId(id));
  }

  @Post('payroll/runs/:id/adjustments')
  addAdjustment(@Param('id') id: string, @Body() body: unknown) {
    return this.payroll.addAdjustment(parseId(id), parseBody(adjustmentSchema, body));
  }

  @Post('payroll/runs/:id/approve')
  @HttpCode(200)
  approve(@Param('id') id: string) {
    return this.payroll.advance(parseId(id), 'approve');
  }

  @Post('payroll/runs/:id/mark-paid')
  @HttpCode(200)
  markPaid(@Param('id') id: string) {
    return this.payroll.advance(parseId(id), 'mark-paid');
  }

  @Post('payroll/runs/:id/remit')
  @HttpCode(200)
  remit(@Param('id') id: string) {
    return this.payroll.advance(parseId(id), 'remit');
  }

  @Get('payroll/runs/:id/schedule/:kind')
  @Header('content-type', 'text/csv; charset=utf-8')
  async schedule(@Param('id') id: string, @Param('kind') kind: string) {
    if (!['bank', 'paye', 'pension'].includes(kind)) throw new Error('Unknown schedule');
    const { csv } = await this.payroll.schedule(parseId(id), kind as 'bank' | 'paye' | 'pension');
    return csv;
  }

  /* A staff member's own slips */

  @Get('my/payslips')
  myPayslips() {
    return this.payroll.myPayslips();
  }
}

@Module({ controllers: [PayrollController], providers: [PayrollService] })
export class PayrollModule {}
