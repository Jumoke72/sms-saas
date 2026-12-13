import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { naira, routeSchema, vehicleSchema, type FuelRow, type RouteRow } from '@sms/shared';
import { Alert, Button, Card, DataTable, Field, PageHeader, SelectField } from '@sms/ui';
import { api } from '../api';
import { errorText, fieldErrors, useSchool } from '../school';
import { StudentPicker, fmtDate, today, useStudents } from './addons.js';

/** Transport: routes with their buses and riders, pickup stops, and the fuel book. */
export function Transport() {
  const { school } = useSchool();
  const queryClient = useQueryClient();
  const routes = useQuery({ queryKey: ['routes', school.id], queryFn: () => api<RouteRow[]>(`/schools/${school.id}/transport/routes`) });
  const fuel = useQuery({ queryKey: ['fuel', school.id], queryFn: () => api<FuelRow[]>(`/schools/${school.id}/transport/fuel`) });
  const students = useStudents(school.id);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['routes', school.id] });
    void queryClient.invalidateQueries({ queryKey: ['fuel', school.id] });
  };

  const [routeForm, setRouteForm] = useState({ name: '', description: '' });
  const [routeErrors, setRouteErrors] = useState<Record<string, string>>({});
  const [vehicleForm, setVehicleForm] = useState({ name: '', plate: '', routeId: '', driverName: '', driverPhone: '' });
  const [vehicleErrors, setVehicleErrors] = useState<Record<string, string>>({});
  const [pickupForm, setPickupForm] = useState({ studentId: '', routeId: '', stop: '' });
  const [fuelForm, setFuelForm] = useState({ vehicleId: '', onDate: today(), litres: '', costNaira: '' });

  const addRoute = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/transport/routes`, { method: 'POST', body }),
    onSuccess: () => {
      setRouteForm({ name: '', description: '' });
      refresh();
    },
    onError: (err) => setRouteErrors(fieldErrors(err)),
  });
  const addVehicle = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/transport/vehicles`, { method: 'POST', body }),
    onSuccess: () => {
      setVehicleForm({ name: '', plate: '', routeId: '', driverName: '', driverPhone: '' });
      refresh();
    },
    onError: (err) => setVehicleErrors(fieldErrors(err)),
  });
  const assignPickup = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/transport/pickups`, { method: 'PUT', body }),
    onSuccess: () => {
      setPickupForm({ studentId: '', routeId: '', stop: '' });
      refresh();
    },
  });
  const logFuel = useMutation({
    mutationFn: (body: unknown) => api(`/schools/${school.id}/transport/fuel`, { method: 'POST', body }),
    onSuccess: () => {
      setFuelForm({ vehicleId: '', onDate: today(), litres: '', costNaira: '' });
      refresh();
    },
  });

  const vehicles = (routes.data ?? []).flatMap((r) => r.vehicles.map((v) => ({ ...v, routeName: r.name })));

  function submitRoute(e: FormEvent) {
    e.preventDefault();
    const parsed = routeSchema.safeParse({ name: routeForm.name, description: routeForm.description || undefined });
    if (!parsed.success) return setRouteErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setRouteErrors({});
    addRoute.mutate(parsed.data);
  }

  function submitVehicle(e: FormEvent) {
    e.preventDefault();
    const parsed = vehicleSchema.safeParse({
      name: vehicleForm.name,
      plate: vehicleForm.plate || undefined,
      routeId: vehicleForm.routeId || null,
      driverName: vehicleForm.driverName || undefined,
      driverPhone: vehicleForm.driverPhone || undefined,
    });
    if (!parsed.success) return setVehicleErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    setVehicleErrors({});
    addVehicle.mutate(parsed.data);
  }

  const anyError = addRoute.error ?? addVehicle.error ?? assignPickup.error ?? logFuel.error;

  return (
    <>
      <PageHeader title="Transport" subtitle="Routes, buses and drivers, who rides where, and the fuel book." />
      {anyError != null && <Alert>{errorText(anyError)}</Alert>}
      <div className="two-col">
        <Card title="Routes">
          <DataTable<RouteRow>
            columns={[
              { header: 'Route', cell: (r) => <>{r.name}{r.description ? <span className="muted"> — {r.description}</span> : null}</> },
              { header: 'Riders', cell: (r) => r.students },
              { header: 'Buses', cell: (r) => (r.vehicles.length ? r.vehicles.map((v) => `${v.name}${v.plate ? ` (${v.plate})` : ''}`).join(', ') : '—') },
            ]}
            rows={routes.data ?? []}
            rowKey={(r) => r.id}
            empty="No routes yet. Add the first one below."
          />
          <form onSubmit={submitRoute} className="stack" style={{ marginTop: 12 }}>
            <div className="grid-2">
              <Field label="Route name" value={routeForm.name} onChange={(e) => setRouteForm((v) => ({ ...v, name: e.target.value }))} error={routeErrors.name} />
              <Field label="Description" value={routeForm.description} onChange={(e) => setRouteForm((v) => ({ ...v, description: e.target.value }))} />
            </div>
            <Button type="submit" disabled={addRoute.isPending}>Add route</Button>
          </form>
          <form onSubmit={submitVehicle} className="stack" style={{ marginTop: 16 }}>
            <div className="grid-2">
              <Field label="Bus name" value={vehicleForm.name} onChange={(e) => setVehicleForm((v) => ({ ...v, name: e.target.value }))} error={vehicleErrors.name} />
              <Field label="Plate" value={vehicleForm.plate} onChange={(e) => setVehicleForm((v) => ({ ...v, plate: e.target.value }))} />
            </div>
            <div className="grid-2">
              <SelectField label="Route" value={vehicleForm.routeId} onChange={(e) => setVehicleForm((v) => ({ ...v, routeId: e.target.value }))}>
                <option value="">Unassigned</option>
                {(routes.data ?? []).map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </SelectField>
              <Field label="Driver" value={vehicleForm.driverName} onChange={(e) => setVehicleForm((v) => ({ ...v, driverName: e.target.value }))} />
            </div>
            <div className="grid-2">
              <Field label="Driver phone" value={vehicleForm.driverPhone} onChange={(e) => setVehicleForm((v) => ({ ...v, driverPhone: e.target.value }))} error={vehicleErrors.driverPhone} />
              <div style={{ alignSelf: 'end' }}><Button type="submit" disabled={addVehicle.isPending}>Add bus</Button></div>
            </div>
          </form>
        </Card>
        <div className="stack">
          <Card title="Pickup stops">
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (pickupForm.studentId && pickupForm.routeId && pickupForm.stop.trim()) assignPickup.mutate(pickupForm);
              }}
            >
              <StudentPicker label="Student" students={students} value={pickupForm.studentId} onChange={(id) => setPickupForm((v) => ({ ...v, studentId: id }))} />
              <div className="grid-2">
                <SelectField label="Route" value={pickupForm.routeId} onChange={(e) => setPickupForm((v) => ({ ...v, routeId: e.target.value }))}>
                  <option value="">Choose…</option>
                  {(routes.data ?? []).map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </SelectField>
                <Field label="Stop" placeholder="e.g. Allen junction" value={pickupForm.stop} onChange={(e) => setPickupForm((v) => ({ ...v, stop: e.target.value }))} />
              </div>
              <Button type="submit" disabled={assignPickup.isPending || !pickupForm.studentId || !pickupForm.routeId || !pickupForm.stop.trim()}>Assign pickup</Button>
            </form>
          </Card>
          <Card title="Fuel book">
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                logFuel.mutate({ vehicleId: fuelForm.vehicleId, onDate: fuelForm.onDate, litres: Number(fuelForm.litres), costNaira: Number(fuelForm.costNaira) });
              }}
            >
              <div className="grid-2">
                <SelectField label="Bus" value={fuelForm.vehicleId} onChange={(e) => setFuelForm((v) => ({ ...v, vehicleId: e.target.value }))}>
                  <option value="">Choose…</option>
                  {vehicles.map((v) => (
                    <option key={v.id} value={v.id}>{v.name} — {v.routeName}</option>
                  ))}
                </SelectField>
                <Field label="Date" type="date" value={fuelForm.onDate} onChange={(e) => setFuelForm((v) => ({ ...v, onDate: e.target.value }))} />
              </div>
              <div className="grid-2">
                <Field label="Litres" type="number" min={0} step="0.1" value={fuelForm.litres} onChange={(e) => setFuelForm((v) => ({ ...v, litres: e.target.value }))} />
                <Field label="Cost (₦)" type="number" min={0} value={fuelForm.costNaira} onChange={(e) => setFuelForm((v) => ({ ...v, costNaira: e.target.value }))} />
              </div>
              <Button type="submit" disabled={logFuel.isPending || !fuelForm.vehicleId || !Number(fuelForm.litres)}>Log fuel</Button>
            </form>
            <DataTable<FuelRow>
              columns={[
                { header: 'Date', cell: (f) => fmtDate(f.onDate) },
                { header: 'Bus', cell: (f) => f.vehicleName },
                { header: 'Litres', cell: (f) => f.litres },
                { header: 'Cost', cell: (f) => naira(f.costKobo) },
              ]}
              rows={fuel.data ?? []}
              rowKey={(f) => f.id}
              empty="Nothing in the fuel book yet."
            />
          </Card>
        </div>
      </div>
    </>
  );
}
