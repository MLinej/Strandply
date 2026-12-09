import { useEffect, useState } from 'react';
import { Outlet, useLocation, useMatches, useNavigate } from 'react-router';
import { PrimaryScope } from '@/lib/primary-scope';
import type { RouteHandle } from '../route-handle';
import { useSession } from '../session';
import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

const COLLAPSE_KEY = 'strandply.sidebarCollapsed';

function readCollapsed() {
  try {
    const saved = localStorage.getItem(COLLAPSE_KEY);
    if (saved !== null) return saved === '1';
  } catch {
    /* ignore */
  }
  return typeof window !== 'undefined' && window.innerWidth < 1024;
}

const PHONE = '(max-width: 767px)';

/** Below the md breakpoint the sidebar becomes a slide-over menu. */
function usePhone() {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(PHONE).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(PHONE);
    if (!mq) return;
    const on = () => setPhone(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

export function AppShell() {
  const { logout } = useSession();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [searchOpen, setSearchOpen] = useState(false);
  const phone = usePhone();
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();

  // The phone menu closes when a page is picked, and when the screen grows past phone size.
  useEffect(() => setMenuOpen(false), [pathname, phone]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const matches = useMatches();
  const crumb = [...matches].reverse().find((m) => (m.handle as RouteHandle | undefined)?.crumb)?.handle as RouteHandle | undefined;

  useEffect(() => {
    document.title = crumb?.crumb ? `${crumb.crumb.page} · Strandply ERP` : 'Strandply ERP';
  }, [crumb]);

  // Ctrl K / ⌘ K opens search from anywhere, including while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function toggleSidebar() {
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !c;
    });
  }

  async function onLogout() {
    await logout();
    navigate('/sign-in', { replace: true });
  }

  return (
    // dvh: on phones 100vh includes the browser's address bar, which would hide the bottom of the page.
    <div className="app-root flex h-screen overflow-hidden bg-page supports-[height:100dvh]:h-dvh">
      {!phone && <Sidebar collapsed={collapsed} onToggle={toggleSidebar} onLogout={onLogout} />}
      {phone && menuOpen && (
        <>
          <div aria-hidden className="fixed inset-0 z-40 bg-ink/30" onClick={() => setMenuOpen(false)} />
          <Sidebar collapsed={false} mobile onToggle={() => setMenuOpen(false)} onLogout={onLogout} />
        </>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar crumb={crumb?.crumb} onSearch={() => setSearchOpen(true)} onLogout={onLogout} onMenu={phone ? () => setMenuOpen(true) : undefined} />
        {/* Pages pad themselves with p-6; phones get 12px so tables and forms have room. */}
        <main className="min-h-0 flex-1 overflow-y-auto max-md:[&>.p-6]:p-3">
          {/* Each page is one "screen" for the one-primary-action rule. */}
          <PrimaryScope name={crumb?.crumb?.page ?? 'page'}>
            <Outlet />
          </PrimaryScope>
        </main>
      </div>
      <CommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
