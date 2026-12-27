import { Request, Response, NextFunction } from "express";
import { handleControllerError } from "../../utils/controllerError";
import {
  createPaymentIntentSchema,
  submitOrderSchema,
} from "../../validators/workshops.validator";
import {
  WorkshopServiceError,
  createPaymentIntent,
  getPaymentIntentById,
  getPublicWorkshopBySlug,
  getUserWorkshopOrders,
  listPublicWorkshops,
  submitWorkshopOrder,
  switchPaymentIntentQr,
} from "../../services/workshops/workshops.service";

function getAuthenticatedUserId(req: Request): number | null {
  if (req.user && req.user.role === "user" && typeof req.user.user_id === "number") {
    return req.user.user_id;
  }
  return null;
}

function handleWorkshopError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof WorkshopServiceError) {
    res.status(error.statusCode).json({
      success: false,
      code: error.code,
      message: error.message,
      ...(error.details ? error.details : {}),
    });
    return;
  }
  handleControllerError(error, res, next);
}

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listWorkshopsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = getAuthenticatedUserId(req) ?? undefined;
    const data = await listPublicWorkshops(userId);
    res.set("Vary", "Authorization, Cookie");
    if (userId != null) {
      res.set("Cache-Control", "private, no-store");
    } else {
      res.set("Cache-Control", "public, max-age=15, s-maxage=30, stale-while-revalidate=120");
    }
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleWorkshopError(error, res, next);
  }
}

export async function getWorkshopBySlugController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = getAuthenticatedUserId(req) ?? undefined;
    const data = await getPublicWorkshopBySlug(String(req.params.slug || ""), userId);
    res.set("Vary", "Authorization, Cookie");
    if (userId != null) {
      res.set("Cache-Control", "private, no-store");
    } else {
      res.set("Cache-Control", "public, max-age=15, s-maxage=30, stale-while-revalidate=120");
    }
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleWorkshopError(error, res, next);
  }
}

export async function createPaymentIntentController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = getAuthenticatedUserId(req);
    if (userId == null) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const parsed = createPaymentIntentSchema.parse(req.body);
    const data = await createPaymentIntent(userId, parsed);
    res.status(201).json({ success: true, data });
  } catch (error) {
    handleWorkshopError(error, res, next);
  }
}

export async function getPaymentIntentController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = getAuthenticatedUserId(req);
    if (userId == null) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const intentId = String(req.params.id || "").trim();
    if (!uuidRegex.test(intentId)) {
      res.status(400).json({ success: false, message: "Invalid payment intent ID" });
      return;
    }
    const data = await getPaymentIntentById(userId, intentId);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleWorkshopError(error, res, next);
  }
}

export async function switchPaymentIntentQrController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = getAuthenticatedUserId(req);
    if (userId == null) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const intentId = String(req.params.id || "").trim();
    if (!uuidRegex.test(intentId)) {
      res.status(400).json({ success: false, message: "Invalid payment intent ID" });
      return;
    }
    const data = await switchPaymentIntentQr(userId, intentId);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleWorkshopError(error, res, next);
  }
}

export async function submitOrderController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = getAuthenticatedUserId(req);
    if (userId == null) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const parsed = submitOrderSchema.parse(req.body);
    const result = await submitWorkshopOrder(userId, parsed);
    res.status(result.replayed ? 200 : 201).json({ success: true, data: result });
  } catch (error) {
    handleWorkshopError(error, res, next);
  }
}

export async function getMyOrdersController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = getAuthenticatedUserId(req);
    if (userId == null) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }
    const orders = await getUserWorkshopOrders(userId);
    res.status(200).json({ success: true, data: orders });
  } catch (error) {
    handleWorkshopError(error, res, next);
  }
}
