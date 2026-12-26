import { Request, Response, NextFunction } from "express";
import { verifyToken } from "../utils/jwt";
import { getAuthCookie } from "../utils/authCookie";

/**
 * Optionally parses a user JWT from HttpOnly cookie or Bearer header.
 * Never rejects unauthenticated requests — strictly decorates `req.user`
 * when a valid `user` token is present.
 */
export function optionalUserAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  try {
    const cookieToken = getAuthCookie(req.headers.cookie);
    const authHeader = req.headers.authorization || "";
    const bearerToken =
      authHeader.startsWith("Bearer ") &&
      authHeader.slice(7).trim() &&
      authHeader.slice(7).trim() !== "null" &&
      authHeader.slice(7).trim() !== "undefined"
        ? authHeader.slice(7).trim()
        : null;

    const token = cookieToken || bearerToken;
    if (!token) {
      next();
      return;
    }

    const decoded = verifyToken(token);
    if (decoded && decoded.role === "user" && typeof decoded.user_id === "number") {
      req.user = decoded;
    }
  } catch {
    // Ignore invalid/expired tokens on public read endpoints
  }
  next();
}
