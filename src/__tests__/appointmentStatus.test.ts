import { AppointmentStatus } from '@prisma/client';
import { canTransition } from '../lib/appointmentStatus';

describe('AppointmentStatus Transition Table (canTransition)', () => {
  const allStatuses = Object.values(AppointmentStatus);

  const expectedAllowed: Record<AppointmentStatus, AppointmentStatus[]> = {
    [AppointmentStatus.SCHEDULED]: [
      AppointmentStatus.CHECKED_IN,
      AppointmentStatus.CANCELLED,
      AppointmentStatus.NO_SHOW,
    ],
    [AppointmentStatus.CHECKED_IN]: [AppointmentStatus.IN_PROGRESS, AppointmentStatus.CANCELLED],
    [AppointmentStatus.IN_PROGRESS]: [AppointmentStatus.COMPLETED],
    [AppointmentStatus.COMPLETED]: [],
    [AppointmentStatus.CANCELLED]: [],
    [AppointmentStatus.NO_SHOW]: [],
  };

  const pairs: Array<[AppointmentStatus, AppointmentStatus, boolean]> = [];
  for (const from of allStatuses) {
    for (const to of allStatuses) {
      pairs.push([from, to, expectedAllowed[from].includes(to)]);
    }
  }

  it.each(pairs)('canTransition(%s, %s) === %s', (from, to, expected) => {
    expect(canTransition(from, to)).toBe(expected);
  });
});
