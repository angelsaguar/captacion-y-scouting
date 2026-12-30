import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  signInWithPopup,
  signInWithRedirect,
} from 'firebase/auth';
import { auth, googleProvider } from '@/lib/firebase';
import { useAuthStore } from '@/store/useAuthStore';
import {
  isStrictAdminEmail,
  isStrictAlejandroEmail,
  syncAuthenticatedClubSession,
} from '@/lib/clubAccessAndSync';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from '@/components/ui/card';
import { Loader2, ShieldCheck, Lock } from 'lucide-react';
import { toast } from 'sonner';
import UDLaPovedaLogo from '@/components/layout/UDLaPovedaLogo';

export default function Login() {
  const navigate = useNavigate();
  const { applyVerifiedSession, signOut, sessionError } = useAuthStore();
  const [loading, setLoading] = useState(false);

  const handleGoogleLogin = async () => {
    setLoading(true);
    try {
      let credential;
      try {
        credential = await signInWithPopup(auth, googleProvider);
      } catch (popupErr: any) {
        // Fallback for iPadOS / Safari PWA standalone mode if popups are blocked
        if (
          popupErr?.code === 'auth/popup-blocked' ||
          popupErr?.code === 'auth/operation-not-supported-in-this-environment'
        ) {
          await signInWithRedirect(auth, googleProvider);
          return;
        }
        throw popupErr;
      }

      const fbUser = credential.user;
      const sessionResult = await syncAuthenticatedClubSession(fbUser);
      applyVerifiedSession(sessionResult);

      const { email, role } = sessionResult.identity;
      if (isStrictAdminEmail(email)) {
        toast.success('Bienvenido, Administrador Principal (Sincronización Mac & iPad activa)');
      } else if (isStrictAlejandroEmail(email)) {
        toast.success('Identidad Google, UID y sesión sincronizada verificados correctamente');
      } else if (role === 'ADMIN') {
        toast.success('Identidad verificada: Administrador autorizado');
      } else {
        toast.success('Identidad verificada: Acceso de Ayudante autorizado');
      }

      navigate('/');
    } catch (error: any) {
      const errorMsg =
        error?.message || 'Error al verificar credenciales con Google Authentication';
      await signOut(errorMsg).catch(() => {});
      toast.error(errorMsg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#040f24] flex flex-col items-center justify-center p-4 relative">
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-[#0b397a]/35 rounded-full blur-[128px]" />
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-cyan-500/15 rounded-full blur-[128px]" />
      </div>

      <Card className="w-full max-w-md bg-[#071738]/95 border-[#163a74] shadow-2xl relative z-10">
        <CardHeader className="space-y-1 text-center">
          <div className="mb-2 flex items-center justify-center">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-cyan-500/10 border border-cyan-400/30 text-cyan-300 text-[10px] font-bold">
              <ShieldCheck className="w-3 h-3" /> Acceso Blindado Google Auth + UID Vinculado
            </span>
          </div>
          <div className="flex justify-center mb-3 pt-1">
            <div className="bg-[#041e42]/90 border border-cyan-400/25 p-2.5 rounded-2xl shadow-xl shadow-cyan-500/10">
              <UDLaPovedaLogo className="w-24 h-24 sm:w-28 sm:h-28" />
            </div>
          </div>
          <CardTitle className="text-xl sm:text-2xl font-black tracking-tight text-white uppercase">
            GESTIÓN GLOBAL DE EQUIPO
          </CardTitle>
          <CardDescription className="text-slate-300 font-medium">
            Plataforma privada de Captación y Dirección Deportiva sincronizada para Mac y iPad.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5 pt-2">
          <Button
            type="button"
            onClick={handleGoogleLogin}
            disabled={loading}
            className="w-full bg-white hover:bg-cyan-50 text-[#041e42] font-bold h-12 flex items-center justify-center gap-2.5 cursor-pointer shadow-lg rounded-xl transition-colors"
            id="google-signin-btn"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-[#041e42]" />
                <span>Verificando identidad, UID y sesión...</span>
              </>
            ) : (
              <>
                <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M12 10.2v3.9h5.4c-.2 1.3-1.5 3.8-5.4 3.8-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.2-1.6H12z"
                  />
                </svg>
                <span>Iniciar Sesión con Cuenta Google Verificada</span>
              </>
            )}
          </Button>

          {sessionError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200 leading-relaxed"
            >
              {sessionError}
            </div>
          )}

          <div className="p-3.5 rounded-xl bg-[#040f24]/90 border border-[#143366] text-xs text-slate-300 space-y-1.5">
            <div className="flex items-center gap-1.5 text-white font-bold">
              <Lock className="w-3.5 h-3.5 text-cyan-400" />
              <span>Política de Seguridad Zero-Trust</span>
            </div>
            <p className="leading-relaxed text-[11px] text-slate-400">
              El acceso está restringido exclusivamente a cuentas Google verificadas y autorizadas por el Administrador Principal, con validación de UID en Firebase Authentication y sincronización de sesión en el servidor.
            </p>
          </div>
        </CardContent>

        <CardFooter className="flex flex-col gap-2 pt-0">
          <p className="text-[11px] text-center text-slate-400 font-medium">
            Compatible con Safari y Chrome en macOS y iPadOS.
          </p>
        </CardFooter>
      </Card>

      <div className="mt-6 text-center w-full text-cyan-400/70 text-xs tracking-widest uppercase font-semibold relative z-10">
        © 2026 GESTIÓN GLOBAL DE EQUIPO • PROFESSIONAL SCOUTING DIVISION
      </div>
    </div>
  );
}
