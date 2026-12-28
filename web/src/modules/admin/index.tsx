import type { ModulePages } from '../types';
import { ActivityPage } from './ActivityPage';
import { CitiesPage } from './CitiesPage';
import { CompanySettingsPage } from './CompanySettingsPage';
import { NumbersPage } from './NumbersPage';
import { RolesPage } from './RolesPage';
import { TeamsPage } from './TeamsPage';
import { UsersPage } from './UsersPage';

export const pages: ModulePages = {
  users: UsersPage,
  teams: TeamsPage,
  roles: RolesPage,
  activity: ActivityPage,
  settings: CompanySettingsPage,
  numbers: NumbersPage,
  cities: CitiesPage,
};
