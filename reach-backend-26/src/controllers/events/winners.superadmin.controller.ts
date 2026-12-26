import { Request, Response, NextFunction } from "express";

import winnersService from "../../services/events/winners.superadmin.service";
import {
  addWinnerTeamSchema,
  removeWinnerTeamSchema,
  getWinnersQuerySchema,
} from "../../validators/winners.validator";
import { handleControllerError } from "../../utils/controllerError";
import { throwError } from "../../utils/serviceError";
import { AdminJwtPayload } from "../../utils/jwt";

/**
 * POST /api/v1/admin/winners
 *
 * Adds a Round 2 team as winners for an event at the given position.
 * Expects event_id, team_no, and position.
 */
async function addWinnerTeam(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = addWinnerTeamSchema.parse(req.body || {});

    const data = await winnersService.addWinnerTeam(
      parsed.event_id,
      parsed.team_no,
      parsed.position,
      (req.user as AdminJwtPayload)?.admin_id,
      getPrivileged(req.user),
    );

    res.status(201).json({
      success: true,
      message: "Winner team added successfully",
      data,
    });
  } catch (error: unknown) {
    handleControllerError(error, res, next);
  }
}

/**
 * DELETE /api/v1/admin/:event_id/winners/:team_no
 *
 * Removes a Round 2 team from the winners table for an event.
 */
async function removeWinnerTeam(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = removeWinnerTeamSchema.parse(req.params);

    const data = await winnersService.removeWinnerTeam(
      parsed.event_id,
      parsed.team_no,
      (req.user as AdminJwtPayload)?.admin_id,
      getPrivileged(req.user),
    );

    res.status(200).json({
      success: true,
      message: "Winner team removed successfully",
      data,
    });
  } catch (error: unknown) {
    handleControllerError(error, res, next);
  }
}

/**
 * GET /api/v1/admin/winners/:event_id?
 *
 * Views winners for a specific event (via :event_id param or ?event_id query)
 * or all winners across all events when no event_id is supplied.
 */
async function getWinners(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = getWinnersQuerySchema.parse({
      event_id: req.params?.event_id ?? req.query?.event_id,
    });

    if (parsed.event_id !== undefined) {
      const data = await winnersService.getEventWinners(
        parsed.event_id,
        (req.user as AdminJwtPayload)?.admin_id,
        getPrivileged(req.user),
      );

      res.status(200).json({
        success: true,
        data,
      });
      return;
    }

    const data = await winnersService.getAllWinners(
      (req.user as AdminJwtPayload)?.admin_id,
      getPrivileged(req.user),
    );

    res.status(200).json({
      success: true,
      count: data.length,
      data,
    });
  } catch (error: unknown) {
    handleControllerError(error, res, next);
  }
}

function getPrivileged(user: Request["user"]): boolean {
  return Boolean(user && "privileged" in user && user.privileged);
}

export { addWinnerTeam, removeWinnerTeam, getWinners };
