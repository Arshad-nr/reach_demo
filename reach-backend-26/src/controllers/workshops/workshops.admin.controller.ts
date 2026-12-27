import { Request, Response, NextFunction } from "express";
import { handleControllerError } from "../../utils/controllerError";
import {
  adminOrdersQuerySchema,
  createUpiAccountSchema,
  createWorkshopSchema,
  reconcileCsvSchema,
  updateOrderStatusSchema,
  updateUpiAccountSchema,
  updateWorkshopSchema,
} from "../../validators/workshops.validator";
import {
  WorkshopServiceError,
  createUpiAccount,
  createWorkshop,
  deleteWorkshop,
  emergencyRemoveUpiAccount,
  listAdminWorkshopCatalog,
  listAdminWorkshopOrders,
  listManagedWorkshops,
  listUpiPool,
  reconcileOrdersFromCsv,
  updateAdminOrderStatus,
  updateUpiAccount,
  updateWorkshop,
} from "../../services/workshops/workshops.service";

function getAdminContext(req: Request): { adminId: number; isPrivileged: boolean } | null {
  if (req.user && req.user.role === "admin" && typeof req.user.admin_id === "number") {
    return {
      adminId: req.user.admin_id,
      isPrivileged: req.user.privileged === true,
    };
  }
  return null;
}

function handleAdminError(error: unknown, res: Response, next: NextFunction): void {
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

export async function listAdminWorkshopCatalogController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await listAdminWorkshopCatalog();
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function listAdminOrdersController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const query = adminOrdersQuerySchema.parse(req.query);
    const data = await listAdminWorkshopOrders(ctx.adminId, ctx.isPrivileged, query);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function updateAdminOrderStatusController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const orderId = String(req.params.id || "").trim();
    if (!uuidRegex.test(orderId)) {
      res.status(400).json({ success: false, message: "Invalid order ID" });
      return;
    }
    const parsed = updateOrderStatusSchema.parse(req.body);
    const data = await updateAdminOrderStatus(
      ctx.adminId,
      ctx.isPrivileged,
      orderId,
      parsed,
    );
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function reconcileCsvController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const parsed = reconcileCsvSchema.parse(req.body);
    const data = await reconcileOrdersFromCsv(ctx.adminId, ctx.isPrivileged, parsed);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function listUpiPoolController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const data = await listUpiPool(ctx.adminId, ctx.isPrivileged);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function createUpiAccountController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const parsed = createUpiAccountSchema.parse(req.body);
    const data = await createUpiAccount(ctx.adminId, ctx.isPrivileged, parsed);
    res.status(201).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function updateUpiAccountController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const upiCode = String(req.params.upiCode || "").trim();
    if (!upiCode) {
      res.status(400).json({ success: false, message: "UPI code is required" });
      return;
    }
    const parsed = updateUpiAccountSchema.parse(req.body);
    const data = await updateUpiAccount(ctx.adminId, ctx.isPrivileged, upiCode, parsed);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function emergencyRemoveUpiAccountController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const upiCode = String(req.params.upiCode || "").trim();
    if (!upiCode) {
      res.status(400).json({ success: false, message: "UPI code is required" });
      return;
    }
    const data = await emergencyRemoveUpiAccount(ctx.adminId, ctx.isPrivileged, upiCode);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

function parsePositiveIntId(raw: unknown): number | null {
  const s = String(raw ?? "").trim();
  if (!/^\d+$/.test(s)) return null;
  const num = Number.parseInt(s, 10);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export async function listManagedWorkshopsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const data = await listManagedWorkshops(ctx.adminId, ctx.isPrivileged);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function createWorkshopController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const parsed = createWorkshopSchema.parse(req.body);
    const data = await createWorkshop(ctx.adminId, ctx.isPrivileged, parsed);
    res.status(201).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function updateWorkshopController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const workshopId = parsePositiveIntId(req.params.id);
    if (workshopId == null) {
      res.status(400).json({ success: false, message: "Invalid workshop ID" });
      return;
    }
    const parsed = updateWorkshopSchema.parse(req.body);
    const data = await updateWorkshop(ctx.adminId, ctx.isPrivileged, workshopId, parsed);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}

export async function deleteWorkshopController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ctx = getAdminContext(req);
    if (!ctx) {
      res.status(401).json({ success: false, message: "Admin authentication required" });
      return;
    }
    const workshopId = parsePositiveIntId(req.params.id);
    if (workshopId == null) {
      res.status(400).json({ success: false, message: "Invalid workshop ID" });
      return;
    }
    const data = await deleteWorkshop(ctx.adminId, ctx.isPrivileged, workshopId);
    res.status(200).json({ success: true, data });
  } catch (error) {
    handleAdminError(error, res, next);
  }
}
