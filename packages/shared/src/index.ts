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
  'academics.manage',
  'student.read',
  'student.manage',
  'staff.read',
  'staff.manage',
  'attendance.read',
  'attendance.take',
  'device.manage',
  'timetable.manage',
  'document.manage',
  'exam.manage',
  'exam.score',
  'exam.approve',
  'fee.read',
  'fee.manage',
  'fee.record',
  'payroll.read',
  'payroll.manage',
  'payroll.approve',
  'library.manage',
  'transport.manage',
  'hostel.manage',
  'assignment.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const BASIC: Permission[] = ['school.read', 'module.read'];

/** Default permission bundles. A role assignment is scoped to one school, or to every school when schoolId is null. */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  district_admin: PERMISSIONS,
  school_admin: [
    ...BASIC,
    'module.manage',
    'user.read',
    'user.invite',
    'audit.read',
    'academics.manage',
    'student.read',
    'student.manage',
    'staff.read',
    'staff.manage',
    'attendance.read',
    'attendance.take',
    'device.manage',
    'timetable.manage',
    'document.manage',
    'exam.manage',
    'exam.score',
    'fee.read',
    'fee.manage',
    'fee.record',
    'payroll.read',
    'payroll.manage',
    'library.manage',
    'transport.manage',
    'hostel.manage',
    'assignment.manage',
  ],
  principal: [...BASIC, 'user.read', 'audit.read', 'student.read', 'staff.read', 'attendance.read', 'exam.approve', 'fee.read', 'payroll.read', 'payroll.approve'],
  teacher: [...BASIC, 'student.read', 'attendance.read', 'attendance.take', 'exam.score', 'assignment.manage'],
  accountant: [...BASIC, 'student.read', 'fee.read', 'fee.manage', 'fee.record', 'payroll.read', 'payroll.manage'],
  librarian: [...BASIC, 'student.read', 'library.manage'],
  transport_officer: [...BASIC, 'student.read', 'transport.manage'],
  hostel_warden: [...BASIC, 'student.read', 'hostel.manage'],
  guardian: BASIC,
  student: BASIC,
};

/**
 * Roles whose permissions reach only the records they are linked to. A teacher's student and attendance
 * permissions cover the classes they are assigned to in the current session, not the whole school.
 */
export const CLASS_SCOPED_ROLES: readonly Role[] = ['teacher'];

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
  /** Active module keys, filled in on /me so the app can show only what the school has. */
  modules?: string[];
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

/* ---------- D2: organisation, students, staff, attendance ---------- */

const dateSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
    const out = iso ? v : dmy ? `${dmy[3]}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}` : null;
    if (!out || Number.isNaN(Date.parse(`${out}T00:00:00Z`)) || new Date(`${out}T00:00:00Z`).toISOString().slice(0, 10) !== out) {
      ctx.addIssue({ code: 'custom', message: 'Use a date like 2014-05-03 or 03/05/2014' });
      return z.NEVER;
    }
    return out;
  });
export { dateSchema };

const shortName = z.string().trim().min(1).max(60);
const optionalText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));

export const sessionSchema = z
  .object({ name: shortName, startsOn: dateSchema, endsOn: dateSchema, makeCurrent: z.boolean().default(true) })
  .refine((v) => v.endsOn > v.startsOn, { message: 'The end date must be after the start date', path: ['endsOn'] });
export const termSchema = z
  .object({ name: shortName, startsOn: dateSchema, endsOn: dateSchema, makeCurrent: z.boolean().default(false) })
  .refine((v) => v.endsOn > v.startsOn, { message: 'The end date must be after the start date', path: ['endsOn'] });
export const classSchema = z.object({ name: shortName, level: z.number().int().min(0).max(20).optional() });
export const houseSchema = z.object({ name: shortName });
export const subjectSchema = z.object({ name: shortName, code: optionalText(12) });
export const teachingAssignmentSchema = z.object({ teacherId: z.uuid(), subjectId: z.uuid().nullable().default(null) });

export const GENDERS = ['female', 'male'] as const;
export const STUDENT_STATUSES = ['applicant', 'enrolled', 'withdrawn', 'graduated'] as const;
export type StudentStatus = (typeof STUDENT_STATUSES)[number];

export const guardianInputSchema = z.object({
  fullName: nameSchema,
  phone: phoneSchema,
  email: emailSchema.optional(),
  relationship: z.string().trim().min(2).max(40).default('Guardian'),
  isFeePayer: z.boolean().default(false),
  canPickUp: z.boolean().default(true),
});
export type GuardianInput = z.infer<typeof guardianInputSchema>;

const studentFields = {
  firstName: shortName,
  lastName: shortName,
  otherNames: optionalText(60),
  dateOfBirth: dateSchema,
  gender: z.enum(GENDERS),
  houseId: z.uuid().nullable().optional(),
  cardUid: optionalText(40),
};

export const admitStudentSchema = z.object({
  ...studentFields,
  admissionNo: optionalText(30),
  classId: z.uuid(),
  guardian: guardianInputSchema.optional(),
  /** The guardian has agreed to the school keeping the child's records, including storage outside Nigeria. */
  consentGiven: z.boolean().default(false),
  consentBy: optionalText(120),
});
export type AdmitStudentInput = z.infer<typeof admitStudentSchema>;

export const updateStudentSchema = z.object(studentFields).partial();
export const moveStudentSchema = z.object({ classId: z.uuid() });
export const withdrawStudentSchema = z.object({ outcome: z.enum(['withdrawn', 'transferred', 'graduated']).default('withdrawn'), on: dateSchema.optional() });
export const importStudentsSchema = z.object({ csv: z.string().min(1).max(2_000_000), dryRun: z.boolean().default(true), createMissing: z.boolean().default(false) });

export const STAFF_ROLES = ['school_admin', 'principal', 'teacher', 'accountant', 'librarian', 'transport_officer', 'hostel_warden'] as const;
export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'contract'] as const;
export const addStaffSchema = z.object({
  fullName: nameSchema,
  email: emailSchema,
  phone: phoneSchema.optional(),
  role: z.enum(STAFF_ROLES),
  password: passwordSchema,
  staffNo: optionalText(30),
  jobTitle: optionalText(80),
  employmentType: z.enum(EMPLOYMENT_TYPES).default('full_time'),
  startedOn: dateSchema.optional(),
});
export type AddStaffInput = z.infer<typeof addStaffSchema>;

export const ATTENDANCE_STATUSES = ['present', 'late', 'absent'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];
export type AttendanceMethod = 'manual' | 'qr' | 'rfid';

export const registerSchema = z.object({
  date: dateSchema,
  /** When the teacher saved the register on their device; decides which copy wins when an offline save syncs late. */
  takenAt: z.iso.datetime(),
  /** Made up once per save on the device, so a retry of the same save is recognised. */
  clientId: z.string().min(8).max(64),
  marks: z.array(z.object({ studentId: z.uuid(), status: z.enum(ATTENDANCE_STATUSES), note: optionalText(200) })).min(1).max(200),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const deviceSchema = z.object({ name: shortName, kind: z.enum(['rfid', 'qr']).default('rfid') });
export const tapsSchema = z.object({
  taps: z.array(z.object({ cardUid: z.string().trim().min(1).max(40), at: z.iso.datetime() })).min(1).max(500),
});

/* Response shapes */

export interface Named { id: string; name: string }
export interface SessionInfo extends Named { startsOn: string; endsOn: string; isCurrent: boolean; terms: (Named & { startsOn: string; endsOn: string; isCurrent: boolean })[] }
export interface ClassInfo extends Named { level: number | null; enrolled: number; teachers: { assignmentId: string; teacherId: string; teacherName: string; subjectId: string | null; subjectName: string | null }[] }
export interface SchoolSetup { sessions: SessionInfo[]; classes: ClassInfo[]; houses: Named[]; subjects: (Named & { code: string | null })[] }

export interface StudentRow {
  id: string; admissionNo: string; firstName: string; lastName: string; classId: string | null; className: string | null;
  houseName: string | null; status: StudentStatus; guardianName: string | null;
}
export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }
export interface StudentProfile {
  id: string; schoolId: string; admissionNo: string; firstName: string; lastName: string; otherNames: string | null; dateOfBirth: string;
  gender: (typeof GENDERS)[number]; status: StudentStatus; houseId: string | null; houseName: string | null; cardUid: string | null;
  classId: string | null; className: string | null; consentGivenAt: string | null; consentBy: string | null;
  guardians: { userId: string; fullName: string; phone: string | null; email: string | null; relationship: string; isFeePayer: boolean; canPickUp: boolean }[];
  enrolments: { id: string; sessionName: string; className: string; startsOn: string; endsOn: string | null; outcome: string | null }[];
  attendance: { present: number; late: number; absent: number; recent: { date: string; status: AttendanceStatus; method: AttendanceMethod }[] };
}
export interface ImportReport {
  rows: number; valid: number; imported: number; committed: boolean;
  errors: { row: number; field: string; message: string }[];
  missing: { classes: string[]; houses: string[] };
}
export interface StaffRow { userId: string; fullName: string; email: string | null; phone: string | null; role: Role; staffNo: string | null; jobTitle: string | null; employmentType: string | null; startedOn: string | null }
export interface ClassAttendance { classId: string; className: string; teacherNames: string[]; enrolled: number; present: number; late: number; absent: number; takenAt: string | null; viaDevice: number }
export interface RegisterView {
  classId: string; className: string; date: string; takenAt: string | null;
  students: { id: string; name: string; admissionNo: string; status: AttendanceStatus | null; method: AttendanceMethod | null; markedAt: string | null }[];
}
export interface SchoolOverview { enrolled: number; classes: number; staff: number; hasCurrentSession: boolean; today: { date: string; marked: number; present: number; late: number; absent: number; classesPending: number } }
export interface ChildSummary { studentId: string; name: string; className: string | null; schoolName: string; today: { status: AttendanceStatus; method: AttendanceMethod; markedAt: string } | null; term: { present: number; late: number; absent: number } }
export interface DeviceInfo extends Named { kind: 'rfid' | 'qr'; status: string; lastSeenAt: string | null }

/* ---------- D3: timetable, documents, examinations, notifications ---------- */

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 08:00');
export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as const;

export const periodSchema = z
  .object({ name: shortName, startsAt: timeSchema, endsAt: timeSchema })
  .refine((v) => v.endsAt > v.startsAt, { message: 'The end time must be after the start time', path: ['endsAt'] });

export const scheduleEntrySchema = z.object({
  day: z.number().int().min(1).max(5),
  periodId: z.uuid(),
  subjectId: z.uuid(),
  teacherId: z.uuid().nullable().default(null),
  room: optionalText(40),
});

export const documentUploadSchema = z.object({
  kind: z.enum(['birth_certificate', 'previous_report', 'medical', 'photo', 'other']).default('other'),
  fileName: z.string().trim().min(1).max(160),
  contentType: z.string().trim().min(3).max(120),
  /** Base64 of the file body; capped at roughly 5 MB decoded. */
  data: z.string().min(1).max(7_000_000),
});
export type DocumentUploadInput = z.infer<typeof documentUploadSchema>;

export const scanSchema = z.object({ code: z.string().trim().min(1).max(60) });

export const EXAM_STATUSES = ['open', 'computed', 'published'] as const;
export type ExamStatus = (typeof EXAM_STATUSES)[number];

export const examSchema = z
  .object({
    name: shortName,
    termId: z.uuid(),
    caWeight: z.number().int().min(0).max(100).default(40),
    examWeight: z.number().int().min(0).max(100).default(60),
  })
  .refine((v) => v.caWeight + v.examWeight === 100, { message: 'The weights must add up to 100', path: ['examWeight'] });

export const scoresSchema = z.object({
  classId: z.uuid(),
  subjectId: z.uuid(),
  scores: z
    .array(z.object({ studentId: z.uuid(), ca: z.number().min(0).max(100).nullable(), exam: z.number().min(0).max(100).nullable() }))
    .min(1)
    .max(300),
});
export type ScoresInput = z.infer<typeof scoresSchema>;

/* Response shapes */

export interface PeriodInfo extends Named { startsAt: string; endsAt: string }
export interface TimetableCell { id: string; day: number; periodId: string; subjectName: string; teacherId: string | null; teacherName: string | null; room: string | null }
export interface TimetableView { classId: string; className: string; periods: PeriodInfo[]; entries: TimetableCell[] }

export interface StudentDocument { id: string; kind: string; fileName: string; contentType: string; size: number; uploadedBy: string | null; createdAt: string }

export interface GradeBand { min: number; grade: string; remark: string }
export interface ExamRow { id: string; name: string; termName: string; sessionName: string; status: ExamStatus; caWeight: number; examWeight: number; publishedAt: string | null; version: number }
export interface ExamSubjectState { classId: string; className: string; subjectId: string; subjectName: string; expected: number; entered: number; complete: number }
export interface ExamDetailView extends ExamRow { bands: GradeBand[]; subjects: ExamSubjectState[]; problems: { className: string; subjectName: string; missing: number }[] }
export interface ScoreRow { studentId: string; name: string; admissionNo: string; ca: number | null; exam: number | null; total: number | null; grade: string | null }
export interface ResultLine { subjectName: string; ca: number | null; exam: number | null; total: number | null; grade: string | null; remark: string | null }
export interface StudentResult {
  examId: string; examName: string; termName: string; sessionName: string; version: number; publishedAt: string;
  average: number | null; position: number | null; classSize: number | null; className: string | null; lines: ResultLine[];
}

export interface NotificationRow { id: string; kind: string; title: string; body: string; createdAt: string; readAt: string | null }

/* ---------- D4: finance ---------- */

/** Naira in the API surface, kobo in the database. */
export const toKobo = (naira: number): number => Math.round(naira * 100);
export const fromKobo = (kobo: number): number => kobo / 100;
export const naira = (kobo: number): string => `\u20a6${(kobo / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;

const amountNaira = z.number().positive().max(100_000_000);

export const feeItemSchema = z.object({
  name: shortName,
  amountNaira,
  termId: z.uuid().nullable().default(null),
  classId: z.uuid().nullable().default(null),
});

export const discountSchema = z.object({
  name: shortName,
  kind: z.enum(['percent', 'amount']),
  value: z.number().positive(),
}).refine((v) => v.kind !== 'percent' || v.value <= 100, { message: 'A percentage can be at most 100', path: ['value'] });

export const generateInvoicesSchema = z.object({
  termId: z.uuid(),
  classId: z.uuid().nullable().default(null),
  dueOn: dateSchema,
});

export const PAY_METHODS = ['card', 'transfer', 'ussd'] as const;
export const recordPaymentSchema = z.object({
  amountNaira,
  method: z.enum(['cash', 'transfer', 'pos']),
  reference: optionalText(60),
});
export const paySchema = z.object({
  method: z.enum(PAY_METHODS).default('card'),
  amountNaira: amountNaira.optional(),
});
export const financeSettingsSchema = z.object({
  paystackSubaccount: optionalText(60).nullable().default(null),
  feeReplyPhone: phoneSchema.nullable().optional(),
});

/* Response shapes */

export interface FeeItemRow { id: string; name: string; amountKobo: number; termId: string | null; termName: string | null; classId: string | null; className: string | null; sessionName: string }
export interface DiscountRow { id: string; name: string; kind: 'percent' | 'amount'; value: number; active: boolean }
export interface InvoiceRow {
  id: string; number: string; studentId: string; studentName: string; className: string | null; termName: string;
  status: 'unpaid' | 'part_paid' | 'paid'; totalKobo: number; paidKobo: number; dueOn: string; issuedAt: string; overdue: boolean;
}
export interface InvoiceDetail extends InvoiceRow {
  lines: { description: string; amountKobo: number }[];
  payments: { id: string; amountKobo: number; method: string; status: string; paidAt: string | null; receiptNumber: string | null; reference: string }[];
}
export interface GenerateReport { created: number; skipped: number; totalKobo: number }
export interface FinanceSummary {
  termId: string; termName: string;
  invoicedKobo: number; collectedKobo: number; outstandingKobo: number; invoices: number; paidInvoices: number; overdueInvoices: number;
  byClass: { className: string; invoicedKobo: number; collectedKobo: number; students: number }[];
  recentPayments: { paidAt: string; studentName: string; amountKobo: number; method: string; receiptNumber: string | null }[];
}
export interface ChildInvoice extends Omit<InvoiceRow, 'studentId' | 'studentName' | 'className'> { schoolName: string; lines: { description: string; amountKobo: number }[]; receipts: { number: string; amountKobo: number; paidAt: string }[] }
export interface PayStart { reference: string; authorizationUrl: string; simulated: boolean }
export interface SubscriptionView {
  plan: string; basePriceKobo: number;
  addons: { module: string; name: string; priceKobo: number }[];
  totalPerTermKobo: number; pricingIsPlaceholder: true;
}

/* ---------- D5: payroll ---------- */

export const PAY_KINDS = ['basic', 'housing', 'transport', 'allowance'] as const;
export type PayKind = (typeof PAY_KINDS)[number];

/** A school's statutory rules, stored as versioned data. Rates are fractions (0.15 = 15%). */
export interface PayrollRules {
  /** Marginal bands on ANNUAL taxable income, in naira; upToNaira null = no upper bound. */
  payeBands: { upToNaira: number | null; rate: number }[];
  rentRelief: { rate: number; capNaira: number };
  pension: { enabled: boolean; employeeRate: number; employerRate: number; base: PayKind[]; minStaff: number };
  /** Other statutory schemes, each switchable: housing fund, health insurance and the like. */
  schemes: { key: string; name: string; enabled: boolean; employeeRate: number; base: PayKind[]; pretax: boolean }[];
  workingDaysPerMonth: number;
}

export const payrollRulesSchema: z.ZodType<PayrollRules> = z.object({
  payeBands: z
    .array(z.object({ upToNaira: z.number().positive().nullable(), rate: z.number().min(0).max(0.5) }))
    .min(1)
    .max(12)
    .refine((bands) => bands[bands.length - 1]!.upToNaira === null, { message: 'The last band must have no upper bound' })
    .refine(
      (bands) => bands.slice(0, -1).every((b, i) => b.upToNaira !== null && (i === 0 || b.upToNaira > bands[i - 1]!.upToNaira!)),
      { message: 'Every band except the last needs an upper bound, rising from band to band' },
    ),
  rentRelief: z.object({ rate: z.number().min(0).max(1), capNaira: z.number().min(0) }),
  pension: z.object({ enabled: z.boolean(), employeeRate: z.number().min(0).max(0.25), employerRate: z.number().min(0).max(0.25), base: z.array(z.enum(PAY_KINDS)).min(1), minStaff: z.number().int().min(0) }),
  schemes: z.array(z.object({ key: z.string().min(2).max(20), name: shortName, enabled: z.boolean(), employeeRate: z.number().min(0).max(0.25), base: z.array(z.enum(PAY_KINDS)).min(1), pretax: z.boolean() })).max(10),
  workingDaysPerMonth: z.number().int().min(18).max(26),
});

/**
 * Starter template for Nigeria from January 2026 (Nigeria Tax Act 2025 bands, PRA 2014 pension).
 * EVERY RATE MUST BE CONFIRMED BY THE SCHOOL'S ACCOUNTANT before the first run: the tenant owns its rules.
 */
export const NIGERIA_TEMPLATE_VERSION = '2026-01';
export const NIGERIA_PAYROLL_TEMPLATE: PayrollRules = {
  payeBands: [
    { upToNaira: 800_000, rate: 0 },
    { upToNaira: 3_000_000, rate: 0.15 },
    { upToNaira: 12_000_000, rate: 0.18 },
    { upToNaira: 25_000_000, rate: 0.21 },
    { upToNaira: 50_000_000, rate: 0.23 },
    { upToNaira: null, rate: 0.25 },
  ],
  rentRelief: { rate: 0.2, capNaira: 500_000 },
  pension: { enabled: true, employeeRate: 0.08, employerRate: 0.1, base: ['basic', 'housing', 'transport'], minStaff: 15 },
  schemes: [
    { key: 'nhf', name: 'National Housing Fund', enabled: false, employeeRate: 0.025, base: ['basic'], pretax: true },
    { key: 'nhia', name: 'Health insurance', enabled: false, employeeRate: 0.05, base: ['basic'], pretax: true },
  ],
  workingDaysPerMonth: 22,
};

export const payComponentsSchema = z.object({
  components: z
    .array(z.object({ kind: z.enum(PAY_KINDS), name: shortName, amountNaira: z.number().min(0).max(100_000_000) }))
    .min(1)
    .max(12),
  bankName: optionalText(60),
  bankAccount: optionalText(20),
  annualRentNaira: z.number().min(0).max(1_000_000_000).default(0),
});
export type PayComponentsInput = z.infer<typeof payComponentsSchema>;

export const leaveSchema = z.object({
  userId: z.uuid(),
  kind: z.enum(['annual', 'sick', 'unpaid']),
  fromDate: dateSchema,
  days: z.number().int().min(1).max(31),
  note: optionalText(200),
});

export const runSchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12') });
export const adjustmentSchema = z.object({
  userId: z.uuid(),
  name: shortName,
  amountNaira: z.number().refine((v) => v !== 0, 'The amount cannot be zero').transform((v) => Math.max(-100_000_000, Math.min(100_000_000, v))),
});

export const PAYROLL_STATUSES = ['draft', 'computed', 'approved', 'paid', 'remitted'] as const;
export type PayrollStatus = (typeof PAYROLL_STATUSES)[number];

/* Response shapes */

export interface RulesetView {
  version: number;
  status: 'draft' | 'approved';
  templateVersion: string;
  templateDiffers: boolean;
  approvedBy: string | null;
  rules: PayrollRules;
}
export interface PayrollStaffRow {
  userId: string; fullName: string; role: Role; staffNo: string | null;
  components: { kind: PayKind; name: string; amountKobo: number }[];
  grossKobo: number; bankName: string | null; bankAccount: string | null; annualRentKobo: number;
}
export interface LeaveRow { id: string; userId: string; staffName: string; kind: string; fromDate: string; days: number; note: string | null }
export interface RunRow {
  id: string; month: string; status: PayrollStatus; rulesetVersion: number; staff: number;
  grossKobo: number; payeKobo: number; pensionEmployeeKobo: number; pensionEmployerKobo: number; otherDeductionsKobo: number; netKobo: number;
}
export interface PayslipLine { label: string; amountKobo: number }
export interface PayslipView {
  userId: string; staffName: string; role: Role; bankName: string | null; bankAccount: string | null;
  grossKobo: number; payeKobo: number; pensionEmployeeKobo: number; pensionEmployerKobo: number; otherDeductionsKobo: number; netKobo: number;
  earnings: PayslipLine[]; deductions: PayslipLine[]; annualTaxableKobo: number;
}
export interface RunDetail extends RunRow { slips: PayslipView[]; adjustments: { id: string; userId: string; staffName: string; name: string; amountKobo: number }[] }
export interface MyPayslip { month: string; status: PayrollStatus; schoolName: string; slip: Omit<PayslipView, 'userId' | 'staffName' | 'role'> }

/* ---------- D6: groups and add-on modules ---------- */

export const mergeInSchema = z.object({
  slug: slugSchema,
  adminEmail: emailSchema,
  adminPassword: z.string().min(1).max(200),
});
export interface MergeReport { movedRows: number; mergedAccounts: number; schoolId: string; schoolName: string }

export const bookSchema = z.object({
  title: shortName,
  author: optionalText(80),
  isbn: optionalText(20),
  category: optionalText(40),
  copies: z.number().int().min(1).max(500).default(1),
});
export const loanSchema = z.object({ bookId: z.uuid(), studentId: z.uuid(), dueOn: dateSchema });
export const returnSchema = z.object({ fineNaira: z.number().min(0).max(1_000_000).default(0) });
export interface BookRow { id: string; title: string; author: string | null; isbn: string | null; category: string | null; copies: number; onLoan: number }
export interface LoanRow { id: string; bookTitle: string; studentId: string; studentName: string; className: string | null; issuedOn: string; dueOn: string; returnedOn: string | null; fineKobo: number; overdue: boolean }

export const routeSchema = z.object({ name: shortName, description: optionalText(200) });
export const vehicleSchema = z.object({ name: shortName, plate: optionalText(15), routeId: z.uuid().nullable().default(null), driverName: optionalText(80), driverPhone: phoneSchema.optional() });
export const fuelSchema = z.object({ vehicleId: z.uuid(), onDate: dateSchema, litres: z.number().positive().max(1000), costNaira: z.number().min(0).max(10_000_000) });
export const pickupSchema = z.object({ studentId: z.uuid(), routeId: z.uuid(), stop: shortName });
export interface RouteRow { id: string; name: string; description: string | null; students: number; vehicles: { id: string; name: string; plate: string | null; driverName: string | null; driverPhone: string | null }[] }
export interface FuelRow { id: string; vehicleName: string; onDate: string; litres: number; costKobo: number }

export const roomSchema = z.object({ name: shortName, capacity: z.number().int().min(1).max(100) });
export const allocationSchema = z.object({ studentId: z.uuid(), roomId: z.uuid(), fromDate: dateSchema });
export const visitorSchema = z.object({ studentId: z.uuid(), visitorName: nameSchema, relationship: optionalText(40), note: optionalText(200) });
export const maintenanceSchema = z.object({ roomId: z.uuid(), note: z.string().trim().min(3).max(300) });
export interface RoomRow { id: string; name: string; capacity: number; occupants: { studentId: string; name: string; since: string }[]; openIssues: number }
export interface VisitorRow { id: string; studentName: string; visitorName: string; relationship: string | null; at: string; note: string | null }
export interface MaintenanceRow { id: string; roomName: string; note: string; status: 'open' | 'done'; createdAt: string }

export const assignmentSchema = z.object({
  classId: z.uuid(),
  subjectId: z.uuid(),
  title: shortName,
  instructions: optionalText(2000),
  dueOn: dateSchema,
  maxScore: z.number().int().min(1).max(100).default(10),
});
export const assignmentScoresSchema = z.object({
  scores: z.array(z.object({ studentId: z.uuid(), submitted: z.boolean(), score: z.number().min(0).max(100).nullable() })).min(1).max(300),
});
export interface AssignmentRow { id: string; title: string; className: string; subjectName: string; dueOn: string; maxScore: number; submitted: number; graded: number; enrolled: number }
export interface AssignmentScoreRow { studentId: string; name: string; admissionNo: string; submitted: boolean; score: number | null }
