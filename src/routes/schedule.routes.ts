import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import {
  putWorkingHours,
  getWorkingHours,
  createTimeOff,
  getTimeOffs,
  removeTimeOff,
  getAvailability,
} from '../controllers/schedule.controller';

const router = Router();

// All doctor schedule endpoints require authentication
router.use(authenticate);

router.put('/:doctorId/working-hours', authorize(Role.ORG_ADMIN), putWorkingHours);
router.get(
  '/:doctorId/working-hours',
  authorize(Role.ORG_ADMIN, Role.DOCTOR, Role.RECEPTIONIST, Role.STAFF, Role.PATIENT),
  getWorkingHours
);

router.post('/:doctorId/time-off', authorize(Role.ORG_ADMIN), createTimeOff);
router.get(
  '/:doctorId/time-off',
  authorize(Role.ORG_ADMIN, Role.DOCTOR, Role.RECEPTIONIST, Role.STAFF),
  getTimeOffs
);
router.delete('/:doctorId/time-off/:timeOffId', authorize(Role.ORG_ADMIN), removeTimeOff);

// Availability is accessible to all authenticated roles
router.get('/:doctorId/availability', getAvailability);

export default router;
