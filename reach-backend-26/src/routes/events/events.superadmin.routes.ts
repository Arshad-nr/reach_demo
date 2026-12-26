import express from "express";

import {
  getEventAdmins,
  getAllSystemAdmins,
  assignEventAdmin,
  removeEventAdmin,
  getSuperAdminStats,
  addR2Participants,
  removeR2Team
} from "../../controllers/events/events.superadmin.controller";

import { protect, authorize } from "../../middleware/authMiddleware";

const router = express.Router();

const adminAuth = [protect, authorize("admin")];

// GET /api/v1/superadmin/stats
// Returns platform & event participation, team, and round stats (Superadmin only)
router.get("/superadmin/stats", adminAuth, getSuperAdminStats);

// GET /api/v1/superadmin/admins
// Returns all system administrators
router.get("/superadmin/admins", adminAuth, getAllSystemAdmins);

// GET /api/v1/superadmin/events/:event_id/admins
// Returns all admins assigned to the event
router.get("/superadmin/events/:event_id/admins", adminAuth, getEventAdmins);

// POST /api/v1/superadmin/events/:event_id/admin
// Assigns an admin to the event; body: { admin_id }
router.post("/superadmin/events/:event_id/admin", adminAuth, assignEventAdmin);

// POST /api/v1/admin/events/:event_id/r2participants/:team_no
// Adds a team of participants to an event by team_no.
router.post("/admin/events/:event_id/r2participants/:team_no", adminAuth, addR2Participants);

// DELETE /api/v1/superadmin/events/:event_id/admin
// Removes an admin from the event; body: { admin_id }
router.delete("/superadmin/events/:event_id/admin", adminAuth, removeEventAdmin);


// DELETE /api/v1/admin/events/:event_id/r2team/:team_no
router.delete("/admin/events/:event_id/r2team/:team_no", adminAuth, removeR2Team);
export default router;

