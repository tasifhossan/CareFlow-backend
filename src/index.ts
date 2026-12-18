import express, { Express } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import healthRouter from './routes/health.routes';
import authRouter from './routes/auth.routes';
import organizationRouter from './routes/organization.routes';
import departmentRouter from './routes/department.routes';
import doctorRouter from './routes/doctor.routes';
import scheduleRouter from './routes/schedule.routes';
import patientRouter from './routes/patient.routes';
import appointmentRouter from './routes/appointment.routes';
import queueRouter from './routes/queue.routes';
import { errorHandler } from './middleware/errorHandler';

dotenv.config();

const app: Express = express();
const port = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

app.use('/', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/organizations', organizationRouter);
app.use('/api/departments', departmentRouter);
app.use('/api/doctors', doctorRouter);
app.use('/api/doctors', scheduleRouter);
app.use('/api/patients', patientRouter);
app.use('/api/appointments', appointmentRouter);
app.use('/api/queue', queueRouter);

app.use(errorHandler);

app.listen(port, () => {
  console.log(`[server]: CareFlow Backend running at http://localhost:${port}`);
});

export default app;
