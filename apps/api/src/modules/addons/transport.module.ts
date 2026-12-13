import { Body, ConflictException, Controller, Get, Inject, Injectable, Module, NotFoundException, Param, Post, Put } from '@nestjs/common';
import { sql } from 'kysely';
import { fuelSchema, pickupSchema, routeSchema, toKobo, vehicleSchema, type FuelRow, type RouteRow } from '@sms/shared';
import { assertCanInSchool, currentTenant } from '../../common/context.js';
import { parseBody, parseId } from '../../common/http.js';
import { isDuplicate, requireModule, requireSchool } from '../../common/scope.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

/** Transport: routes with vehicles and drivers, pickup assignments per student, and the fuel log. */
@Injectable()
export class TransportService {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async enter(trx: Trx, schoolId: string) {
    assertCanInSchool('transport.manage', schoolId);
    await requireSchool(trx, schoolId);
    await requireModule(trx, schoolId, 'transport');
  }

  routes(schoolId: string): Promise<RouteRow[]> {
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const routes = await rows(
        trx,
        sql<Omit<RouteRow, 'vehicles'>>`
          select r.id, r.name, r.description,
                 (select count(*)::int from app.pickup_assignment p where p.route_id = r.id) as students
          from app.transport_route r where r.school_id = ${schoolId} order by r.name`,
      );
      const vehicles = await rows(
        trx,
        sql<RouteRow['vehicles'][number] & { routeId: string | null }>`
          select v.id, v.name, v.plate, v.driver_name as "driverName", v.driver_phone as "driverPhone", v.route_id as "routeId"
          from app.vehicle v where v.school_id = ${schoolId} order by v.name`,
      );
      return routes.map((r) => ({ ...r, vehicles: vehicles.filter((v) => v.routeId === r.id).map(({ routeId: _r, ...v }) => v) }));
    });
  }

  async addRoute(schoolId: string, input: { name: string; description?: string }): Promise<{ id: string }> {
    const tenant = currentTenant();
    try {
      return await this.db.tx(async (trx) => {
        await this.enter(trx, schoolId);
        const route = await one(
          trx,
          sql<{ id: string }>`insert into app.transport_route (tenant_id, school_id, name, description) values (${tenant.id}, ${schoolId}, ${input.name}, ${input.description ?? null}) returning id`,
        );
        await recordAudit(trx, tenant.id, { action: 'transport.route_add', entity: 'route', entityId: route!.id, schoolId });
        return route!;
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException('A route with that name already exists');
      throw err;
    }
  }

  async addVehicle(schoolId: string, input: { name: string; plate?: string; routeId: string | null; driverName?: string; driverPhone?: string }): Promise<{ id: string }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      if (input.routeId) {
        const route = await one(trx, sql<{ id: string }>`select id from app.transport_route where id = ${input.routeId} and school_id = ${schoolId}`);
        if (!route) throw new NotFoundException('Not found');
      }
      const vehicle = await one(
        trx,
        sql<{ id: string }>`
          insert into app.vehicle (tenant_id, school_id, name, plate, route_id, driver_name, driver_phone)
          values (${tenant.id}, ${schoolId}, ${input.name}, ${input.plate ?? null}, ${input.routeId}, ${input.driverName ?? null}, ${input.driverPhone ?? null}) returning id`,
      );
      await recordAudit(trx, tenant.id, { action: 'transport.vehicle_add', entity: 'vehicle', entityId: vehicle!.id, schoolId });
      return vehicle!;
    });
  }

  /** One route and stop per student; assigning again replaces it. */
  async assignPickup(schoolId: string, input: { studentId: string; routeId: string; stop: string }): Promise<void> {
    const tenant = currentTenant();
    await this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const ok = await one(
        trx,
        sql<{ ok: boolean }>`
          select exists (select 1 from app.student where id = ${input.studentId} and school_id = ${schoolId} and status = 'enrolled')
             and exists (select 1 from app.transport_route where id = ${input.routeId} and school_id = ${schoolId}) as ok`,
      );
      if (!ok?.ok) throw new NotFoundException('Not found');
      await sql`
        insert into app.pickup_assignment (tenant_id, student_id, route_id, stop)
        values (${tenant.id}, ${input.studentId}, ${input.routeId}, ${input.stop})
        on conflict (tenant_id, student_id) do update set route_id = excluded.route_id, stop = excluded.stop`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'transport.pickup_set', entity: 'student', entityId: input.studentId, schoolId, detail: { routeId: input.routeId } });
    });
  }

  async logFuel(schoolId: string, input: { vehicleId: string; onDate: string; litres: number; costNaira: number }): Promise<{ id: string }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const vehicle = await one(trx, sql<{ id: string }>`select id from app.vehicle where id = ${input.vehicleId} and school_id = ${schoolId}`);
      if (!vehicle) throw new NotFoundException('Not found');
      const entry = await one(
        trx,
        sql<{ id: string }>`
          insert into app.fuel_log (tenant_id, school_id, vehicle_id, on_date, litres, cost_kobo)
          values (${tenant.id}, ${schoolId}, ${input.vehicleId}, ${input.onDate}, ${input.litres}, ${toKobo(input.costNaira)}) returning id`,
      );
      return entry!;
    });
  }

  fuel(schoolId: string): Promise<FuelRow[]> {
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      return rows(
        trx,
        sql<FuelRow>`
          select f.id, v.name as "vehicleName", f.on_date::text as "onDate", f.litres::float as litres, f.cost_kobo::float as "costKobo"
          from app.fuel_log f join app.vehicle v on v.tenant_id = f.tenant_id and v.id = f.vehicle_id
          where f.school_id = ${schoolId} order by f.on_date desc limit 100`,
      );
    });
  }
}

@Controller('schools/:schoolId/transport')
export class TransportController {
  constructor(@Inject(TransportService) private readonly transport: TransportService) {}

  @Get('routes')
  routes(@Param('schoolId') schoolId: string) {
    return this.transport.routes(parseId(schoolId));
  }

  @Post('routes')
  addRoute(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.transport.addRoute(parseId(schoolId), parseBody(routeSchema, body));
  }

  @Post('vehicles')
  addVehicle(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.transport.addVehicle(parseId(schoolId), parseBody(vehicleSchema, body));
  }

  @Put('pickups')
  async assignPickup(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    await this.transport.assignPickup(parseId(schoolId), parseBody(pickupSchema, body));
    return { ok: true };
  }

  @Get('fuel')
  fuel(@Param('schoolId') schoolId: string) {
    return this.transport.fuel(parseId(schoolId));
  }

  @Post('fuel')
  logFuel(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.transport.logFuel(parseId(schoolId), parseBody(fuelSchema, body));
  }
}

@Module({ controllers: [TransportController], providers: [TransportService] })
export class TransportModule {}
