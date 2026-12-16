import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import { getToday, getNext } from '../controllers/queue.controller';

const router = Router();

// All queue endpoints require authentication
router.use(authenticate);

router.get(
  '/today',
  authorize(Role.ORG_ADMIN, Role.RECEPTIONIST, Role.STAFF, Role.DOCTOR),
  getToday
);
router.get('/next', authorize(Role.DOCTOR), getNext);

export default router;
