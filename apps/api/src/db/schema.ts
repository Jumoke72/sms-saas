import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type TimestampNull = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

export interface TenantTable {
  id: Generated<string>;
  slug: string;
  name: string;
  kind: 'school' | 'group';
  status: Generated<'active' | 'suspended' | 'retired'>;
  region: Generated<string>;
  created_at: Timestamp;
}

export interface ModuleTable {
  key: string;
  name: string;
  tier: 'core' | 'addon';
  sort: number;
}

export interface SchoolTable {
  tenant_id: string;
  id: Generated<string>;
  name: string;
  code: string | null;
  status: Generated<'active' | 'archived'>;
  created_at: Timestamp;
}

export interface UserAccountTable {
  tenant_id: string;
  id: Generated<string>;
  full_name: string;
  email: string | null;
  phone: string | null;
  password_hash: string | null;
  totp_secret: string | null;
  totp_enabled: Generated<boolean>;
  status: Generated<'active' | 'disabled'>;
  last_login_at: TimestampNull;
  created_at: Timestamp;
}

export interface RoleAssignmentTable {
  tenant_id: string;
  id: Generated<string>;
  user_id: string;
  role: string;
  school_id: string | null;
  created_at: Timestamp;
}

export interface SessionTable {
  tenant_id: string;
  id: Generated<string>;
  user_id: string;
  refresh_hash: string;
  user_agent: string | null;
  expires_at: Timestamp;
  revoked_at: TimestampNull;
  created_at: Timestamp;
}

export interface OtpChallengeTable {
  tenant_id: string;
  id: Generated<string>;
  phone: string;
  code_hash: string;
  attempts: Generated<number>;
  expires_at: Timestamp;
  consumed_at: TimestampNull;
  created_at: Timestamp;
}

export interface EntitlementTable {
  tenant_id: string;
  school_id: string;
  module_key: string;
  source: 'base' | 'addon';
  active: Generated<boolean>;
  changed_at: Timestamp;
}

export interface AuditLogTable {
  tenant_id: string;
  id: Generated<string>;
  at: Timestamp;
  actor_id: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  school_id: string | null;
  detail: ColumnType<unknown, string | undefined, never>;
}

export interface OutboxTable {
  tenant_id: string;
  id: Generated<string>;
  topic: string;
  payload: ColumnType<unknown, string, never>;
  created_at: Timestamp;
  published_at: TimestampNull;
}

export interface Schema {
  'cp.tenant': TenantTable;
  'cp.module': ModuleTable;
  'app.school': SchoolTable;
  'app.user_account': UserAccountTable;
  'app.role_assignment': RoleAssignmentTable;
  'app.session': SessionTable;
  'app.otp_challenge': OtpChallengeTable;
  'app.entitlement': EntitlementTable;
  'app.audit_log': AuditLogTable;
  'app.outbox': OutboxTable;
}
