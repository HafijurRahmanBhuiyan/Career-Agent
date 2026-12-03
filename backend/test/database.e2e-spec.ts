import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp } from './test-utils';

interface ColumnRecord {
  column_name: string;
  data_type: string;
  udt_name: string;
  datetime_precision: number | null;
}

interface EnumRecord {
  enumlabel: string;
}

interface ConstraintRecord {
  conname: string;
  definition: string;
}

const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('Database (integration)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('has the expected snake_case schema, enums and millisecond timestamps', async () => {
    const columns = await prisma.$queryRaw<ColumnRecord[]>`
      SELECT column_name, data_type, udt_name, datetime_precision
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users'
      ORDER BY ordinal_position
    `;

    expect(columns.map((column) => column.column_name)).toEqual([
      'id',
      'google_sub',
      'email',
      'email_verified',
      'name',
      'picture_url',
      'role',
      'status',
      'created_at',
      'updated_at',
      'last_login_at',
    ]);
    expect(columns.find((column) => column.column_name === 'id')?.udt_name).toBe('uuid');

    const timestamps = columns.filter((column) => column.column_name.endsWith('_at'));
    expect(timestamps).toHaveLength(3);
    expect(
      timestamps.every(
        (column) =>
          column.data_type === 'timestamp with time zone' && column.datetime_precision === 3,
      ),
    ).toBe(true);

    const roles = await prisma.$queryRaw<EnumRecord[]>`
      SELECT e.enumlabel
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'UserRole'
      ORDER BY e.enumsortorder
    `;
    const statuses = await prisma.$queryRaw<EnumRecord[]>`
      SELECT e.enumlabel
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'UserStatus'
      ORDER BY e.enumsortorder
    `;

    expect(roles.map((role) => role.enumlabel)).toEqual(['USER', 'ADMIN']);
    expect(statuses.map((status) => status.enumlabel)).toEqual(['ACTIVE', 'SUSPENDED']);
  });

  it('has the named lowercase-email check constraint', async () => {
    const constraints = await prisma.$queryRaw<ConstraintRecord[]>`
      SELECT conname, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conname = 'users_email_lowercase'
    `;

    expect(constraints).toHaveLength(1);
    expect(constraints[0]?.definition).toContain('lower');
  });

  it('creates UUIDv7 ids and rejects uppercase emails', async () => {
    const suffix = `${process.pid}${Date.now()}`;
    const googleSub = `db-integration-${suffix}`;
    const email = `db-integration-${suffix}@example.test`;
    const user = await prisma.user.create({
      data: { googleSub, email, name: 'Database integration test' },
    });

    try {
      expect(user.id).toMatch(UUID_V7_PATTERN);

      await expect(
        prisma.$executeRaw`
          INSERT INTO "users" ("id", "google_sub", "email", "name", "updated_at")
          VALUES (gen_random_uuid(), ${googleSub.toUpperCase()}, ${email.toUpperCase()}, 'uppercase email', CURRENT_TIMESTAMP)
        `,
      ).rejects.toThrow(/users_email_lowercase/);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
