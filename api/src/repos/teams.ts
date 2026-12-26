import type { NewRow, Patch } from './masters';

/** Table `teams`. A user is in one team at most (users.team_id); the manager may set the members' permissions. */
export interface Team {
  id: string;
  name: string;
  managerId: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export type TeamPatch = Patch<Team, 'name' | 'managerId'>;

/** Every read ignores soft-deleted teams. */
export interface TeamRepo {
  getById(id: string): Promise<Team | null>;
  /** Every team, by name. */
  listAll(): Promise<Team[]>;
  /** @throws UniqueViolationError('teams', 'name') */
  create(row: NewRow<Team>): Promise<Team>;
  /** @throws UniqueViolationError('teams', 'name') */
  update(id: string, patch: TeamPatch): Promise<Team | null>;
  softDelete(id: string, at: string): Promise<boolean>;
}
