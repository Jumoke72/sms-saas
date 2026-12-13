import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Module, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { discountSchema, feeItemSchema, financeSettingsSchema, generateInvoicesSchema, paySchema, recordPaymentSchema } from '@sms/shared';
import { AccessLevel, parseBody, parseId } from '../../common/http.js';
import { FinanceService } from './finance.service.js';
import { GATEWAY, createGateway } from './gateway.js';

@Controller()
export class FinanceController {
  constructor(@Inject(FinanceService) private readonly finance: FinanceService) {}

  /* Fee structure */

  @Get('schools/:schoolId/fees/items')
  feeItems(@Param('schoolId') schoolId: string) {
    return this.finance.feeItems(parseId(schoolId));
  }

  @Post('schools/:schoolId/fees/items')
  addFeeItem(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.finance.addFeeItem(parseId(schoolId), parseBody(feeItemSchema, body));
  }

  @Delete('schools/:schoolId/fees/items/:itemId')
  @HttpCode(204)
  removeFeeItem(@Param('schoolId') schoolId: string, @Param('itemId') itemId: string) {
    return this.finance.removeFeeItem(parseId(schoolId), parseId(itemId));
  }

  @Get('students/:studentId/discounts')
  discounts(@Param('studentId') studentId: string) {
    return this.finance.discounts(parseId(studentId));
  }

  @Post('students/:studentId/discounts')
  addDiscount(@Param('studentId') studentId: string, @Body() body: unknown) {
    return this.finance.addDiscount(parseId(studentId), parseBody(discountSchema, body));
  }

  @Delete('discounts/:discountId')
  @HttpCode(204)
  endDiscount(@Param('discountId') discountId: string) {
    return this.finance.endDiscount(parseId(discountId));
  }

  /* Invoices and payments */

  @Post('schools/:schoolId/fees/generate')
  @HttpCode(200)
  generate(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.finance.generate(parseId(schoolId), parseBody(generateInvoicesSchema, body));
  }

  @Get('schools/:schoolId/invoices')
  invoices(
    @Param('schoolId') schoolId: string,
    @Query('status') status?: string,
    @Query('classId') classId?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
  ) {
    return this.finance.invoices(parseId(schoolId), {
      status: ['unpaid', 'part_paid', 'paid', 'overdue'].includes(status ?? '') ? status : undefined,
      classId: classId ? parseId(classId) : undefined,
      q: q?.trim().slice(0, 80) || undefined,
      page: Math.max(1, Math.floor(Number(page)) || 1),
    });
  }

  @Get('invoices/:id')
  invoiceDetail(@Param('id') id: string) {
    return this.finance.invoiceDetail(parseId(id));
  }

  @Post('invoices/:id/payments')
  recordPayment(@Param('id') id: string, @Body() body: unknown) {
    return this.finance.recordPayment(parseId(id), parseBody(recordPaymentSchema, body));
  }

  @Post('schools/:schoolId/fees/remind')
  @HttpCode(200)
  remind(@Param('schoolId') schoolId: string, @Query('termId') termId?: string) {
    return this.finance.remind(parseId(schoolId), termId);
  }

  @Get('schools/:schoolId/finance/summary')
  summary(@Param('schoolId') schoolId: string, @Query('termId') termId?: string) {
    return this.finance.summary(parseId(schoolId), termId);
  }

  @Put('schools/:schoolId/finance/settings')
  @HttpCode(204)
  async setSettings(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    await this.finance.setSettings(parseId(schoolId), parseBody(financeSettingsSchema, body));
  }

  @Get('schools/:schoolId/subscription')
  subscription(@Param('schoolId') schoolId: string) {
    return this.finance.subscription(parseId(schoolId));
  }

  /* Guardian side */

  @Get('my/children/:studentId/invoices')
  childInvoices(@Param('studentId') studentId: string) {
    return this.finance.childInvoices(parseId(studentId));
  }

  @Post('my/invoices/:id/pay')
  @HttpCode(200)
  pay(@Param('id') id: string, @Body() body: unknown) {
    return this.finance.startPayment(parseId(id), parseBody(paySchema, body));
  }

  /* Provider callbacks: no tenant host, no sign-in; authenticated by signature or reference. */

  @Post('webhooks/paystack')
  @HttpCode(200)
  @AccessLevel('open')
  webhook(@Req() req: Request & { rawBody?: Buffer }, @Headers('x-paystack-signature') signature?: string) {
    return this.finance.webhook(req.rawBody, signature, req.body);
  }

  @Post('pay/simulate/:reference')
  @HttpCode(200)
  @AccessLevel('open')
  simulate(@Param('reference') reference: string) {
    return this.finance.simulate(reference.slice(0, 120));
  }
}

@Module({
  controllers: [FinanceController],
  providers: [FinanceService, { provide: GATEWAY, useFactory: createGateway }],
})
export class FinanceModule {}
