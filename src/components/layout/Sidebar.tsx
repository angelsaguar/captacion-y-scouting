import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Users,
  LayoutDashboard,
  TrendingUp,
  UsersRound,
  Settings,
  LogOut,
  Trophy,
  Search,
  Plus,
  X,
  ChevronLeft,
  ClipboardList,
  Shield,
  LayoutGrid,
  Swords,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/useAuthStore';
import { ClubModuleId, isRouteAllowedForUser } from '@/lib/clubAccessAndSync';
import { canAccessAdminPanel, getRoleDisplayLabel } from '@/lib/permissions';
import UDLaPovedaLogo from './UDLaPovedaLogo';

const menuItems = [
  { icon: LayoutGrid, label: 'Volver al Portal', path: '/' },
  { icon: LayoutDashboard, label: 'Dashboard', path: '/scouting' },
  { icon: Swords, label: 'Estadísticas Rivales', path: '/estadisticas-rivales' },
  { icon: Users, label: 'Jugadores', path: '/players' },
  { icon: UsersRound, label: 'Scouters', path: '/observers' },
  { icon: Trophy, label: 'Necesidades', path: '/needs' },
  { icon: ClipboardList, label: 'Entrenadores', path: '/coaches' },
  { icon: Search, label: 'Comparador', path: '/comparison' },
  { icon: Shield, label: 'Campograma', path: '/campograma' },
  { icon: TrendingUp, label: 'Analítica', path: '/analytics' },
];

interface SidebarProps {
  onClose?: () => void;
  onCollapse?: () => void;
  isCollapsed?: boolean;
}

export default function Sidebar({ onClose, onCollapse }: SidebarProps) {
  const location = useLocation();
  const { user, signOut } = useAuthStore();

  const allowedMods = (user?.allowedModules || []) as ClubModuleId[];
  const visibleMenuItems = menuItems.filter((item) =>
    isRouteAllowedForUser(item.path, user?.role, allowedMods)
  );
  const canCreateScoutingPlayer = isRouteAllowedForUser('/players/new', user?.role, allowedMods);

  return (
    <aside className="w-full lg:w-64 bg-[#06142e] text-white flex flex-col h-full lg:border-r border-[#143366] relative">
      <div className="p-5 flex items-center justify-between gap-2.5 border-b border-[#143366]/70">
        <div className="flex items-center gap-3 min-w-0">
          <div className="bg-[#041e42] border border-cyan-400/25 p-1 rounded-xl flex-shrink-0 shadow-sm">
            <UDLaPovedaLogo className="w-11 h-11" />
          </div>
          <div className="min-w-0">
            <h1 className="font-bold text-sm tracking-tight leading-tight text-white">
              Gestión global de equipo
            </h1>
            <p className="text-[10px] text-cyan-400 uppercase tracking-widest font-semibold mt-0.5">
              Plataforma Deportiva
            </p>
          </div>
        </div>

        {onClose && (
          <button
            onClick={onClose}
            className="lg:hidden text-slate-400 hover:text-white p-2 rounded-lg hover:bg-[#0c244f] transition-colors shrink-0"
            aria-label="Cerrar menú"
            id="close-sidebar-mobile-btn"
          >
            <X className="w-5 h-5" />
          </button>
        )}

        {onCollapse && (
          <button
            onClick={onCollapse}
            className="hidden lg:flex text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-[#0c244f] transition-colors border border-[#143366] shrink-0"
            aria-label="Colapsar menú"
            title="Ocultar menú"
            id="collapse-sidebar-btn"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        )}
      </div>

      <nav className="flex-1 px-4 py-4 space-y-1 overflow-y-auto">
        {visibleMenuItems.map((item) => (
          <Link
            key={item.path}
            to={item.path}
            className={cn(
              'flex items-center gap-3 px-3 py-2 rounded-lg transition-all duration-200 group',
              location.pathname === item.path
                ? 'bg-[#0b397a] text-white border border-cyan-400/35 shadow-sm shadow-cyan-500/10'
                : 'text-slate-300/80 hover:bg-[#0c244f] hover:text-white'
            )}
          >
            <item.icon
              className={cn(
                'w-5 h-5 transition-transform group-hover:scale-110',
                location.pathname === item.path ? 'text-cyan-300' : ''
              )}
            />
            <span className="text-sm font-medium">{item.label}</span>
          </Link>
        ))}

        {canAccessAdminPanel(user) && (
          <Link
            to="/admin"
            className={cn(
              'flex items-center gap-3 px-3 py-2 rounded-lg transition-all duration-200 group',
              location.pathname === '/admin'
                ? 'bg-[#0b397a] text-white border border-cyan-400/35 shadow-sm shadow-cyan-500/10'
                : 'text-slate-300/80 hover:bg-[#0c244f] hover:text-white'
            )}
          >
            <Settings
              className={cn(
                'w-5 h-5',
                location.pathname === '/admin' ? 'text-cyan-300' : ''
              )}
            />
            <span className="text-sm font-medium">Administración</span>
          </Link>
        )}
      </nav>

      <div className="p-4 border-t border-[#143366] space-y-4">
        {canCreateScoutingPlayer && (
          <Link
            to="/players/new"
            className="w-full bg-white text-[#041e42] font-bold hover:bg-cyan-50 flex items-center justify-center gap-2 py-2 rounded-lg mb-4 cursor-pointer shadow-sm transition-colors"
          >
            <Plus className="w-4 h-4 text-[#0096c7]" />
            <span className="text-xs uppercase">Nuevo Jugador</span>
          </Link>
        )}

        <div className="flex items-center gap-3 px-2">
          <div className="w-8 h-8 rounded-full bg-[#0b397a] border border-cyan-400/40 text-cyan-100 flex items-center justify-center text-xs font-bold shrink-0">
            {(user?.nombre || 'US').substring(0, 2).toUpperCase()}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate text-white">{user?.nombre}</p>
            <p className="text-[10px] text-cyan-400/80 uppercase">{getRoleDisplayLabel(user?.role)}</p>
          </div>
          <button
            onClick={() => signOut()}
            className="text-slate-400 hover:text-red-400 p-1"
            title="Cerrar sesión"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
