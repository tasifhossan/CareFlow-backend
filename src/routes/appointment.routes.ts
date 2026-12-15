import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import { create } from '../controllers/appointment.controller';

const router = Router();

// All appointment endpoints require authentication
router.use(authenticate);

router.post('/', authorize(Role.ORG_ADMIN, Role.RECEPTIONIST, Role.PATIENT), create);

export default router;
