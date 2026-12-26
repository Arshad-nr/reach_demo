import express from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { protect, authorize } from "../../middleware/authMiddleware";
import { optionalUserAuth } from "../../middleware/optionalAuth";
import {
  createPaymentIntentController,
  getMyOrdersController,
  getPaymentIntentController,
  getWorkshopBySlugController,
  listWorkshopsController,
  submitOrderController,
  switchPaymentIntentQrController,
} from "../../controllers/workshops/workshops.public.controller";

const router = express.Router();

const userAuth = [protect, authorize("user")];

// Guard against rapid QR pool switching / hold DoS (per authenticated user)
const switchQrLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10, // Outer HTTP guard; exact per-user 5/15m enforced inside service layer
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    if (req.user && req.user.role === "user" && typeof req.user.user_id === "number") {
      return `ws-switch-user-${req.user.user_id}`;
    }
    return ipKeyGenerator(req.ip || "0.0.0.0");
  },
  message: {
    success: false,
    code: "SWITCH_QR_RATE_LIMITED",
    message: "Too many QR switches. Please wait a few minutes and try again.",
  },
});

const checkoutWriteLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many checkout requests. Please wait a moment.",
  },
});

// ── Public Catalog (optional user auth strictly to attach my_registration) ──
router.get("/workshops", optionalUserAuth, listWorkshopsController);

// ── Authenticated Static Paths MUST precede /:slug ──
router.get("/workshops/my-orders", userAuth, getMyOrdersController);
router.post(
  "/workshops/payment-intents",
  userAuth,
  checkoutWriteLimiter,
  createPaymentIntentController,
);
router.get(
  "/workshops/payment-intents/:id",
  userAuth,
  getPaymentIntentController,
);
router.post(
  "/workshops/payment-intents/:id/switch-qr",
  userAuth,
  switchQrLimiter,
  switchPaymentIntentQrController,
);
router.post(
  "/workshops/orders",
  userAuth,
  checkoutWriteLimiter,
  submitOrderController,
);

// ── Public Detail by slug (never exposes QR/VPA) ──
router.get("/workshops/:slug", optionalUserAuth, getWorkshopBySlugController);

export default router;
