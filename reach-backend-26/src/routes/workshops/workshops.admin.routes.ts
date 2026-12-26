import express from "express";
import { protect, authorize } from "../../middleware/authMiddleware";
import {
  createUpiAccountController,
  emergencyRemoveUpiAccountController,
  listAdminOrdersController,
  listAdminWorkshopCatalogController,
  listUpiPoolController,
  reconcileCsvController,
  updateAdminOrderStatusController,
  updateUpiAccountController,
} from "../../controllers/workshops/workshops.admin.controller";

const router = express.Router();
const adminAuth = [protect, authorize("admin")];

router.get("/admin/workshops/catalog", adminAuth, listAdminWorkshopCatalogController);
router.get("/admin/workshops/orders", adminAuth, listAdminOrdersController);
router.patch("/admin/workshops/orders/:id/status", adminAuth, updateAdminOrderStatusController);
router.post("/admin/workshops/orders/reconcile-csv", adminAuth, reconcileCsvController);

router.get("/admin/workshops/upi-pool", adminAuth, listUpiPoolController);
router.post("/admin/workshops/upi-pool", adminAuth, createUpiAccountController);
router.patch("/admin/workshops/upi-pool/:upiCode", adminAuth, updateUpiAccountController);
router.delete("/admin/workshops/upi-pool/:upiCode", adminAuth, emergencyRemoveUpiAccountController);

export default router;
