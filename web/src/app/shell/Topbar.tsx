import { ChevronRight, Menu, Search } from 'lucide-react';
import { Kbd } from '@/components/ui';
import { NotificationsMenu } from './NotificationsMenu';
import { UserMenu } from './UserMenu';

export interface Crumb {
  module: string;
  page: string;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Topbar.dc.html: 60px, 24px side padding. Breadcrumb (module › page) left, 420px search trigger
 * centred, then notifications, a 28px divider and the user menu.
 */
export function Topbar({ crumb, onSearch, onLogout, onMenu }: { crumb: Crumb | undefined; onSearch: () => void; onLogout: () => void; /** Phones: opens the menu. */ onMenu?: () => void }) {
  return (
    <header id="app-topbar" className="sticky top-0 z-30 flex h-topbar shrink-0 items-center gap-2 border-b border-border bg-card px-3 sm:gap-4 sm:px-6">
      {onMenu && (
        <button
          type="button"
          onClick={onMenu}
          aria-label="Open menu"
          aria-controls="app-sidebar"
          className="-ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-pager text-muted hover:bg-page hover:text-ink"
        >
          <Menu size={20} strokeWidth={1.8} aria-hidden />
        </button>
      )}
      <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-base text-muted sm:flex-none lg:min-w-[260px]">
        {crumb && (
          <>
            {/* Phones show just the page name. */}
            <span className="hidden truncate sm:inline">{crumb.module}</span>
            <ChevronRight size={14} strokeWidth={1.8} className="hidden shrink-0 sm:block" aria-hidden />
            <span aria-current="page" className="truncate font-semibold text-ink">
              {crumb.page}
            </span>
          </>
        )}
      </nav>

      <div className="flex shrink-0 justify-center sm:flex-1">
        <button
          type="button"
          onClick={onSearch}
          aria-keyshortcuts="Control+K Meta+K"
          aria-label="Search anything"
          className="flex h-ctl w-9 items-center justify-center gap-2 rounded border border-border bg-page text-base text-faint hover:border-faint sm:w-full sm:max-w-[420px] sm:justify-start sm:pl-3 sm:pr-2"
        >
          <Search size={16} strokeWidth={1.8} aria-hidden />
          <span className="hidden flex-1 text-left sm:inline">Search anything...</span>
          <span className="hidden sm:inline-flex">
            <Kbd>{isMac ? '⌘ K' : 'Ctrl K'}</Kbd>
          </span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-2 sm:gap-4">
        <NotificationsMenu />
        <span className="hidden h-7 w-px bg-border sm:block" aria-hidden />
        <UserMenu onLogout={onLogout} />
      </div>
    </header>
  );
}
