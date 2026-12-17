import { z } from 'zod';

const id = z.string().min(1);
const number = z.number().finite();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
});
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const timestamp = z.string().refine(value => Number.isFinite(Date.parse(value)));
const intensive = z.object({
  id, name: z.string(), enabled: z.boolean().default(true),
  countsFor: z.enum(['ride', 'express', 'all']).default('ride'),
  startTime: time.optional(), endTime: time.optional(),
  dateStart: date.optional(), dateEnd: date.optional(),
  tiers: z.array(z.object({ trips: number, bonus: number })),
});
const entry = z.object({
  id, sessionId: id, timestamp, type: z.enum(['income', 'expense']), amount: number,
  platform: z.enum(['grab', 'bolt', 'vip', 'etc']).optional(),
  orderType: z.enum(['ride', 'express']).optional(),
  paymentType: z.enum(['cash', 'transfer', 'credit']).optional(),
  appFare: number.optional(), customerPaid: number.optional(), tip: number.optional(),
  driverNet: number.optional(), expenseCategory: z.string().optional(), note: z.string().optional(),
  fuelPrice: number.optional(), fuelLiters: number.optional(),
  tripDuration: number.nonnegative().optional(), tripStartTime: timestamp.optional(),
});
const session = z.object({
  id, date, startTime: timestamp, endTime: timestamp.optional(),
  grabPayoutAmount: number.optional(), entries: z.array(entry),
  intensivesSnapshot: z.array(intensive).optional(),
  pausedAt: timestamp.optional(), totalPausedMs: number.nonnegative().optional(),
});
const profile = z.object({
  vehicleType: z.enum(['electric', 'petrol']), commissionRate: number,
  fuelType: z.enum(['diesel', '91', '95', 'e20']).optional(),
  chargingType: z.enum(['home', 'public']).optional(),
  dailyGoal: number.optional(), intensives: z.array(intensive).optional(),
  language: z.enum(['en', 'th']).optional(), moveTimerMinutes: number.optional(),
  shiftStart: time.optional(), shiftEnd: time.optional(), shiftMode: z.enum(['normal', 'night']).optional(),
});
const backup = z.object({
  sessions: z.array(session),
  profile: profile.nullable().optional(),
}).refine(({ sessions }) => {
  const sessionIds = new Set<string>();
  const entryIds = new Set<string>();
  let activeCount = 0;
  for (const shift of sessions) {
    if (sessionIds.has(shift.id) || (!shift.endTime && ++activeCount > 1)) return false;
    sessionIds.add(shift.id);
    for (const item of shift.entries) {
      if (item.sessionId !== shift.id || entryIds.has(item.id)) return false;
      entryIds.add(item.id);
    }
  }
  return true;
}, { message: 'Backup contains conflicting shift or entry IDs, or multiple active shifts.' });

export type LocalBackup = z.infer<typeof backup>;

export function parseLocalBackup(text: string): LocalBackup {
  return backup.parse(JSON.parse(text.replace(/^\uFEFF/, '')));
}
