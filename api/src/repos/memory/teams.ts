import type { Team, TeamRepo } from '../teams';
import { SoftTable } from './crud';
import type { MemoryStore } from './store';

export class MemoryTeamRepo extends SoftTable<Team> implements TeamRepo {
  constructor(store: MemoryStore) {
    super(store, 'teams', 'teams', ['name']);
  }

  async listAll() {
    return structuredClone(this.live().sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })));
  }
}
