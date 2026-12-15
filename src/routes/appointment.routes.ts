import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import { create, getAll, getById, reschedule } from '../controllers/appointment.controller';

const router = Router();

// All appointment endpoints require authentication
router.use(authenticate);

router.post('/', authorize(Role.ORG_ADMIN, Role.RECEPTIONIST, Role.PATIENT), create);
router.get(
  '/',
  authorize(Role.ORG_ADMIN, Role.RECEPTIONIST, Role.STAFF, Role.DOCTOR, Role.PATIENT),
  getAll
);
router.get(
  '/:id',
  authorize(Role.ORG_ADMIN, Role.RECEPTIONIST, Role.STAFF, Role.DOCTOR, Role.PATIENT),
  getById
);
router.post(
  '/:id/reschedule',
  authorize(Role.ORG_ADMIN, Role.RECEPTIONIST, Role.PATIENT),
  reschedule
);

export default router;
