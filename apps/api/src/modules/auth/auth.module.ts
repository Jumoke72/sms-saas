import { Body, Controller, Get, Headers, HttpCode, Inject, Module, Post } from '@nestjs/common';
import { loginSchema, otpRequestSchema, otpVerifySchema, refreshSchema, totpEnableSchema } from '@sms/shared';
import { currentTenant } from '../../common/context.js';
import { AccessLevel, parseBody } from '../../common/http.js';
import { AuthService } from './auth.service.js';
import { Notifier } from './notifier.js';

@Controller()
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  /** What the sign-in screen needs before anyone is signed in. */
  @Get('tenant')
  @AccessLevel('tenant')
  tenant() {
    const t = currentTenant();
    return { slug: t.slug, name: t.name, kind: t.kind };
  }

  @Post('auth/login')
  @HttpCode(200)
  @AccessLevel('tenant')
  login(@Body() body: unknown, @Headers('user-agent') ua?: string) {
    return this.auth.login(parseBody(loginSchema, body), ua ?? null);
  }

  @Post('auth/otp/request')
  @HttpCode(200)
  @AccessLevel('tenant')
  requestOtp(@Body() body: unknown) {
    return this.auth.requestOtp(parseBody(otpRequestSchema, body).phone);
  }

  @Post('auth/otp/verify')
  @HttpCode(200)
  @AccessLevel('tenant')
  verifyOtp(@Body() body: unknown, @Headers('user-agent') ua?: string) {
    const input = parseBody(otpVerifySchema, body);
    return this.auth.verifyOtp(input.phone, input.code, ua ?? null);
  }

  @Post('auth/refresh')
  @HttpCode(200)
  @AccessLevel('tenant')
  refresh(@Body() body: unknown) {
    return this.auth.refresh(parseBody(refreshSchema, body).refreshToken);
  }

  @Post('auth/logout')
  @HttpCode(204)
  async logout() {
    await this.auth.logout();
  }

  @Get('me')
  me() {
    return this.auth.me();
  }

  @Post('auth/totp/setup')
  @HttpCode(200)
  totpSetup() {
    return this.auth.totpSetup();
  }

  @Post('auth/totp/enable')
  @HttpCode(200)
  totpEnable(@Body() body: unknown) {
    return this.auth.totpEnable(parseBody(totpEnableSchema, body).code);
  }
}

@Module({ controllers: [AuthController], providers: [AuthService, Notifier], exports: [AuthService] })
export class AuthModule {}
