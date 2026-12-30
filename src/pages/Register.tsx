import React from 'react';
import { Link } from 'react-router-dom';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ShieldAlert, ArrowLeft } from 'lucide-react';
import UDLaPovedaLogo from '@/components/layout/UDLaPovedaLogo';

export default function Register() {
  return (
    <div className="min-h-screen bg-[#040f24] flex items-center justify-center p-4">
      <Card className="w-full max-w-md bg-[#071738] border-[#163a74] shadow-2xl relative z-10">
        <CardHeader className="space-y-2 text-center">
          <div className="flex justify-center mb-2">
            <div className="bg-[#041e42] border border-cyan-400/25 p-2 rounded-2xl shadow-lg">
              <UDLaPovedaLogo className="w-20 h-20" />
            </div>
          </div>
          <CardTitle className="text-xl font-bold tracking-tight text-white uppercase">
            REGISTRO PÚBLICO DESHABILITADO
          </CardTitle>
          <CardDescription className="text-slate-300">
            Por motivos de seguridad, el alta libre mediante claves estáticas ha sido desactivada.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="p-4 rounded-xl bg-[#040f24] border border-[#143366] flex items-start gap-3 text-xs text-slate-300 leading-relaxed">
            <ShieldAlert className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
            <div>
              El acceso a <strong>Gestión global de equipo</strong> requiere iniciar sesión con una cuenta Google expresamente autorizada y vinculada por UID en Firebase Authentication.
            </div>
          </div>
        </CardContent>
        <CardFooter>
          <Link to="/login" className="w-full">
            <Button className="w-full bg-[#0b397a] hover:bg-cyan-600 text-white font-bold h-11 flex items-center justify-center gap-2 transition-colors">
              <ArrowLeft className="w-4 h-4" />
              <span>Volver al Inicio de Sesión Google</span>
            </Button>
          </Link>
        </CardFooter>
      </Card>
    </div>
  );
}
