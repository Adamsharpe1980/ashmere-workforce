import { z } from 'zod';
import { HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import type { FastifyRequest } from 'fastify';

export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');
export const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time must be HH:MM');
export const zId = z.coerce.number().int().positive();
export const zAcks = z.record(z.string(), z.string()).default({});

export function userOf(req: FastifyRequest): CurrentUser {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  return req.user;
}
export function staffOf(req: FastifyRequest): CurrentUser & { employeeId: number } {
  const u = requirePerm(req.user, 'staff.self');
  if (!u.employeeId) throw new HttpError(403, 'This account is not linked to an employee.');
  return u as CurrentUser & { employeeId: number };
}
export function idParam(req: FastifyRequest): number {
  return zId.parse((req.params as any).id);
}
