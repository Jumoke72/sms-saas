import { Body, Controller, Get, Headers, HttpCode, Inject, Module, Param, Post, Put, Query } from '@nestjs/common';
import { deviceSchema, registerSchema, scanSchema, tapsSchema } from '@sms/shared';
import { AccessLevel, parseBody, parseId } from '../../common/http.js';
import { AttendanceService } from './attendance.service.js';

@Controller()
export class AttendanceController {
  constructor(@Inject(AttendanceService) private readonly attendance: AttendanceService) {}

  @Get('schools/:schoolId/overview')
  overview(@Param('schoolId') schoolId: string) {
    return this.attendance.overview(parseId(schoolId));
  }

  @Get('schools/:schoolId/attendance')
  summary(@Param('schoolId') schoolId: string, @Query('date') date?: string) {
    return this.attendance.summary(parseId(schoolId), date);
  }

  @Get('classes/:classId/register')
  register(@Param('classId') classId: string, @Query('date') date?: string) {
    return this.attendance.register(parseId(classId), date);
  }

  @Put('classes/:classId/register')
  saveRegister(@Param('classId') classId: string, @Body() body: unknown) {
    return this.attendance.saveRegister(parseId(classId), parseBody(registerSchema, body));
  }

  @Get('my/children')
  myChildren() {
    return this.attendance.myChildren();
  }

  @Post('schools/:schoolId/scan')
  @HttpCode(200)
  scan(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.attendance.scan(parseId(schoolId), parseBody(scanSchema, body).code);
  }

  @Get('schools/:schoolId/devices')
  listDevices(@Param('schoolId') schoolId: string) {
    return this.attendance.listDevices(parseId(schoolId));
  }

  @Post('schools/:schoolId/devices')
  createDevice(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.attendance.createDevice(parseId(schoolId), parseBody(deviceSchema, body));
  }

  /** Called by card readers, not people: authenticated by the device key, addressed to the school's host. */
  @Post('devices/taps')
  @HttpCode(200)
  @AccessLevel('tenant')
  taps(@Headers('x-device-key') key: string | undefined, @Body() body: unknown) {
    return this.attendance.recordTaps(key, parseBody(tapsSchema, body).taps);
  }
}

@Module({ controllers: [AttendanceController], providers: [AttendanceService] })
export class AttendanceModule {}
