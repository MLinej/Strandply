import type { Team, TeamRepo } from '../teams';
import { PgSoftTable, type Db } from './db';

export class PgTeamRepo extends PgSoftTable<Team> implements TeamRepo {
  constructor(db: Db) {
    super(db, 'teams', ['id', 'name', 'manager_id', 'created_by', 'created_at', 'updated_at', 'deleted_at'], 'teams', { teams_name_uq: 'name' });
  }

  override async listAll() {
    const sql = this.db();
    return [...(await sql<Team[]>`SELECT ${sql(this.cols)} FROM teams WHERE deleted_at IS NULL ORDER BY name::text COLLATE natural_ci, id`)];
  }
}
