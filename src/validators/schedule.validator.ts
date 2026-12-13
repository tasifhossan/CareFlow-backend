import { z } from 'zod';
import { DateTime } from 'luxon';

const ISO_DATE_TIME_REGEX =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

const isoDateStringSchema = (fieldName: string) =>
  z
    .string()
    .trim()
    .refine((val) => ISO_DATE_TIME_REGEX.test(val) && !isNaN(Date.parse(val)), {
      message: `${fieldName} must be a valid ISO date/time string`,
    })
    .transform((val) => new Date(val));

export const workingHoursBlockSchema = z
  .object({
    dayOfWeek: z
      .number()
      .int('dayOfWeek must be an integer')
      .min(0, 'dayOfWeek must be between 0 and 6')
      .max(6, 'dayOfWeek must be between 0 and 6'),
    startMinute: z
      .number()
      .int('startMinute must be an integer')
      .min(0, 'startMinute must be at least 0')
      .max(1439, 'startMinute must be less than 1440'),
    endMinute: z
      .number()
      .int('endMinute must be an integer')
      .min(1, 'endMinute must be greater than 0')
      .max(1440, 'endMinute must be at most 1440'),
  })
  .strict()
  .refine((block) => block.startMinute < block.endMinute, {
    message: 'startMinute must be strictly less than endMinute',
  });

export const putWorkingHoursSchema = z
  .object({
    hours: z.array(workingHoursBlockSchema),
  })
  .strict()
  .superRefine((data, ctx) => {
    const blocksByDay = new Map<number, Array<{ startMinute: number; endMinute: number }>>();

    for (const block of data.hours) {
      const existing = blocksByDay.get(block.dayOfWeek) ?? [];
      existing.push({ startMinute: block.startMinute, endMinute: block.endMinute });
      blocksByDay.set(block.dayOfWeek, existing);
    }

    for (const [dayOfWeek, blocks] of blocksByDay.entries()) {
      if (blocks.length > 4) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['hours'],
          message: `Maximum 4 working hour blocks allowed per day (dayOfWeek ${dayOfWeek})`,
        });
      }

      const sorted = [...blocks].sort(
        (a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute
      );

      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const curr = sorted[i];
        if (curr.startMinute < prev.endMinute) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['hours'],
            message: `Working hour blocks cannot overlap on dayOfWeek ${dayOfWeek}`,
          });
          break;
        }
      }
    }
  });

export type PutWorkingHoursInput = z.infer<typeof putWorkingHoursSchema>;

export const createTimeOffSchema = z
  .object({
    startsAt: isoDateStringSchema('startsAt'),
    endsAt: isoDateStringSchema('endsAt'),
    reason: z
      .string()
      .trim()
      .min(1, 'Reason cannot be empty')
      .max(500, 'Reason must be at most 500 characters')
      .optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (!(data.startsAt instanceof Date) || !(data.endsAt instanceof Date)) {
        return true;
      }
      return data.endsAt.getTime() > data.startsAt.getTime();
    },
    {
      path: ['endsAt'],
      message: 'endsAt must be after startsAt',
    }
  );

export type CreateTimeOffInput = z.infer<typeof createTimeOffSchema>;

export const getTimeOffQuerySchema = z
  .object({
    from: isoDateStringSchema('from').optional(),
    to: isoDateStringSchema('to').optional(),
  })
  .refine(
    (data) => {
      if (data.from instanceof Date && data.to instanceof Date) {
        return data.to.getTime() >= data.from.getTime();
      }
      return true;
    },
    {
      path: ['to'],
      message: 'to must be on or after from',
    }
  );

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const parseQueryInt = (val: unknown): unknown => {
  if (val === undefined || val === '') return undefined;
  if (typeof val === 'number') return val;
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    return Number(val.trim());
  }
  return val;
};

export const getAvailabilityQuerySchema = z.object({
  date: z
    .string({ message: 'date is required (YYYY-MM-DD)' })
    .trim()
    .refine(
      (val) =>
        DATE_ONLY_REGEX.test(val) &&
        DateTime.fromFormat(val, 'yyyy-MM-dd', { zone: 'utc' }).isValid,
      { message: 'date must be a valid YYYY-MM-DD calendar date' }
    ),
  durationMinutes: z.preprocess(
    parseQueryInt,
    z
      .number({ message: 'durationMinutes must be an integer' })
      .int('durationMinutes must be an integer')
      .min(5, 'durationMinutes must be between 5 and 240')
      .max(240, 'durationMinutes must be between 5 and 240')
      .refine((n) => n % 5 === 0, {
        message: 'durationMinutes must be a multiple of 5',
      })
      .default(30)
  ),
  slotMinutes: z.preprocess(
    parseQueryInt,
    z
      .number({ message: 'slotMinutes must be an integer' })
      .int('slotMinutes must be an integer')
      .min(5, 'slotMinutes must be between 5 and 60')
      .max(60, 'slotMinutes must be between 5 and 60')
      .refine((n) => n % 5 === 0, {
        message: 'slotMinutes must be a multiple of 5',
      })
      .default(15)
  ),
});

export type GetAvailabilityQueryInput = z.infer<typeof getAvailabilityQuerySchema>;
