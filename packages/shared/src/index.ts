import { z } from 'zod';

/* ---------- Roles and permissions ---------- */

export const ROLES = [
  'district_admin',
  'school_admin',
  'principal',
  'teacher',
  'accountant',
  'librarian',
  'transport_officer',
  'hostel_warden',
  'guardian',
  'student',
] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  district_admin: 'District admin',
  school_admin: 'School administrator',
  principal: 'Principal',
  teacher: 'Teacher',
  accountant: 'Accountant',
  librarian: 'Librarian',
  transport_officer: 'Transport officer',
  hostel_warden: 'Hostel warden',
  guardian: 'Parent or guardian',
  student: 'Student',
};

export const PERMISSIONS = [
  'school.read',
  'school.create',
  'module.read',
  'module.manage',
  'user.read',
  'user.invite',
  'audit.read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const BASIC: Permission[] = ['school.read', 'module.read'];

/** Default permission bundles. A role assignment is scoped to one school, or to every school when schoolId is null. */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  district_admin: PERMISSIONS,
  school_admin: [...BASIC, 'module.manage', 'user.read', 'user.invite', 'audit.read'],
  principal: [...BASIC, 'user.read', 'audit.read'],
  teacher: BASIC,
  accountant: BASIC,
  librarian: BASIC,
  transport_officer: BASIC,
  hostel_warden: BASIC,
  guardian: BASIC,
  student: BASIC,
};

/** Staff roles sign in with a password; guardians and students never have one. */
export const PASSWORD_ROLES: readonly Role[] = ROLES.filter((r) => r !== 'guardian' && r !== 'student');

export interface RoleAssignment {
  role: Role;
  schoolId: string | null;
}

export function hasPermission(roles: readonly RoleAssignment[], permission: Permission, schoolId?: string | null): boolean {
  return roles.some(
    (a) => ROLE_PERMISSIONS[a.role].includes(permission) && (a.schoolId === null || schoolId == null || a.schoolId === schoolId),
  );
}

/* ---------- Field rules ---------- */

export const RESERVED_SLUGS = ['www', 'api', 'app', 'admin', 'mail', 'status', 'support', 'help', 'static', 'assets', 'cdn'];

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, 'Use 3 to 40 lowercase letters, numbers or hyphens')
  .refine((s) => !RESERVED_SLUGS.includes(s), 'That address is reserved');

/** Accepts Nigerian local numbers (0803...) and international numbers; returns E.164. */
export function normalisePhone(input: string): string | null {
  const digits = input.replace(/[\s\-().]/g, '');
  if (/^0[7-9][01]\d{8}$/.test(digits)) return `+234${digits.slice(1)}`;
  if (/^234[7-9][01]\d{8}$/.test(digits)) return `+${digits}`;
  if (/^\+[1-9]\d{9,14}$/.test(digits)) return digits;
  return null;
}

export const phoneSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const n = normalisePhone(v);
    if (!n) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid phone number' });
      return z.NEVER;
    }
    return n;
  });

export const emailSchema = z.email('Enter a valid email address').trim().toLowerCase().max(254);
export const passwordSchema = z.string().min(10, 'Use at least 10 characters').max(200);
const nameSchema = z.string().trim().min(2).max(120);

/* ---------- Request bodies ---------- */

export const signupSchema = z.object({
  schoolName: nameSchema,
  slug: slugSchema,
  kind: z.enum(['school', 'group']).default('school'),
  adminName: nameSchema,
  adminEmail: emailSchema,
  adminPhone: phoneSchema.optional(),
  password: passwordSchema,
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  identifier: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(200),
  totp: z.string().regex(/^\d{6}$/).optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const otpRequestSchema = z.object({ phone: phoneSchema });
export const otpVerifySchema = z.object({ phone: phoneSchema, code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') });
export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(300) });
export const totpEnableSchema = z.object({ code: z.string().regex(/^\d{6}$/) });

export const createSchoolSchema = z.object({
  name: nameSchema,
  code: z.string().trim().min(2).max(12).optional(),
});

export const inviteUserSchema = z
  .object({
    fullName: nameSchema,
    email: emailSchema.optional(),
    phone: phoneSchema.optional(),
    role: z.enum(ROLES),
    schoolId: z.uuid().nullable().optional(),
    password: passwordSchema.optional(),
  })
  .refine((v) => v.email || v.phone, { message: 'Give an email address or a phone number', path: ['email'] });
export type InviteUserInput = z.infer<typeof inviteUserSchema>;

export const setModuleSchema = z.object({ active: z.boolean() });

/* ---------- Responses ---------- */

export interface TenantInfo {
  id: string;
  slug: string;
  name: string;
  kind: 'school' | 'group';
}

export interface SchoolSummary {
  id: string;
  name: string;
  code: string | null;
}

export interface ModuleState {
  key: string;
  name: string;
  tier: 'core' | 'addon';
  active: boolean;
}

export interface MeResponse {
  user: { id: string; fullName: string; email: string | null; phone: string | null; totpEnabled: boolean };
  tenant: TenantInfo;
  roles: RoleAssignment[];
  schools: SchoolSummary[];
}

export interface TokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface UserSummary {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  status: string;
  roles: RoleAssignment[];
}
