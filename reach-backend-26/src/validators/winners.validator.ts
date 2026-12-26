import { z } from "zod";

const eventIdSchema = z.coerce
  .number()
  .int("Event ID must be an integer")
  .positive("Event ID must be a positive integer");

const teamNoSchema = z.coerce
  .number()
  .int("Team number must be an integer")
  .positive("Team number must be a positive integer");

const positionSchema = z.coerce
  .number()
  .int("Position must be an integer")
  .positive("Position must be a positive integer")
  .max(3, "Position must be between 1 and 3");

const addWinnerTeamSchema = z.object({
  event_id: eventIdSchema,
  team_no: teamNoSchema,
  position: positionSchema,
});

const removeWinnerTeamSchema = z.object({
  event_id: eventIdSchema,
  team_no: teamNoSchema,
});

const getWinnersQuerySchema = z.object({
  event_id: eventIdSchema.optional(),
});

type AddWinnerTeamInput = z.infer<typeof addWinnerTeamSchema>;
type RemoveWinnerTeamInput = z.infer<typeof removeWinnerTeamSchema>;
type GetWinnersQuery = z.infer<typeof getWinnersQuerySchema>;

export {
  addWinnerTeamSchema,
  removeWinnerTeamSchema,
  getWinnersQuerySchema,
  AddWinnerTeamInput,
  RemoveWinnerTeamInput,
  GetWinnersQuery,
};
