import express from "express";

import {
  addWinnerTeam,
  getWinners,
  removeWinnerTeam,
} from "../../controllers/events/winners.superadmin.controller";
import { protect, authorize } from "../../middleware/authMiddleware";

const router = express.Router();
const superadminAuth = [protect, authorize("admin")];

router.post("/admin/winners", superadminAuth, addWinnerTeam);

router.delete(
  "/admin/:event_id/winners/:team_no",
  superadminAuth,
  removeWinnerTeam,
);

router.get("/superadmin/winners", superadminAuth, getWinners);
router.get(
  "/admin/winners/:event_id",
  superadminAuth,
  getWinners,
);

export default router;
